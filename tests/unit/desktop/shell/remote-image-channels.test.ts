/**
 * Remote images on desktop (OF2 follow-up; UX §5.3 "Remote images
 * blocked"): the `remoteImages.*` channels' guards and holder checks, the
 * consent stored in `doc_view.remote_images`, and the `/_remote/` route,
 * which refuses before any fetch unless the document's consent is on or
 * the holding window loaded that one image.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  RemoteImageGrants,
  type RemoteImageRouteDeps,
  readRemoteImage,
  remoteImageHeaders,
} from "@/desktop/main/remote-image-route";
import { calls } from "@/desktop/shared/ipc-contract";
import type { SqliteDriver } from "@/desktop/storage/engine/driver";
import type { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { dispatch, type StorageRequest } from "@/desktop/storage/protocol";
import { remoteImagePath } from "@/lib/assets/remote-image";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import {
  createTempDir,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const A = 1;
const B = 2;
const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const SRC = "https://images.example.com/photo.png";
const FORBIDDEN = {
  ok: false,
  error: { code: "forbidden", retryable: false },
} as const;
const REFUSED = {
  ok: false,
  error: { code: "invalid_argument", retryable: false },
} as const;

describe("remoteImages channels: guards", () => {
  test("get, set and allowOne take a document id; allowOne a bounded src", () => {
    expect(calls["remoteImages.get"].req({ docId: DOC })).toBe(true);
    expect(calls["remoteImages.get"].req({ docId: "x" })).toBe(false);
    expect(calls["remoteImages.set"].req({ docId: DOC, on: true })).toBe(true);
    expect(calls["remoteImages.set"].req({ docId: DOC, on: 1 })).toBe(false);
    expect(calls["remoteImages.set"].req({ docId: DOC })).toBe(false);
    const allow = calls["remoteImages.allowOne"].req;
    expect(allow({ docId: DOC, src: SRC })).toBe(true);
    expect(allow({ docId: DOC, src: "x".repeat(4097) })).toBe(false);
    expect(allow({ docId: DOC, src: 7 })).toBe(false);
    expect(allow({ docId: DOC, src: SRC, extra: 1 })).toBe(false);
  });
});

describe("remoteImages channels: main and storage", () => {
  let temp: ReturnType<typeof createTempDir>;
  let library: Library;
  let registry: OpenDocRegistry;
  let grants: RemoteImageGrants;

  const create = () => {
    let id = 0;
    const call = (async (op: string, args: unknown) => {
      const result = dispatch(library, {
        id: ++id,
        op,
        args,
      } as StorageRequest);
      if (!result.ok) throw result.error;
      return result.value;
    }) as StorageCall;
    return createDocHandlers({
      registry,
      remoteImages: grants,
      call,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "test-build",
    });
  };

  beforeEach(() => {
    temp = createTempDir("tinydocy-remote-images-");
    library = openTestLibrary(temp.dir, createNodeHost());
    library.createDoc({ id: DOC });
    library.createDoc({ id: OTHER });
    registry = new OpenDocRegistry();
    grants = new RemoteImageGrants();
  });
  afterEach(() => {
    library.shutdown();
    temp.cleanUp();
  });

  test("the consent is off by default, saved per document, and survives a reopen", async () => {
    const { handlers: h } = create();
    await h["doc.open"](A, { docId: DOC });
    expect(await h["remoteImages.get"](A, { docId: DOC })).toEqual({
      ok: true,
      value: { on: false },
    });
    expect(await h["remoteImages.set"](A, { docId: DOC, on: true })).toEqual({
      ok: true,
      value: null,
    });
    expect(library.remoteImages(DOC)).toBe(true);
    expect(library.remoteImages(OTHER)).toBe(false);
    await h["doc.close"](A, { docId: DOC });
    await h["doc.open"](B, { docId: DOC });
    expect(await h["remoteImages.get"](B, { docId: DOC })).toEqual({
      ok: true,
      value: { on: true },
    });
  });

  test("a window that doesn't hold the document can't read, save or load", async () => {
    const { handlers: h } = create();
    await h["doc.open"](A, { docId: DOC });
    expect(await h["remoteImages.get"](B, { docId: DOC })).toEqual(FORBIDDEN);
    expect(await h["remoteImages.set"](B, { docId: DOC, on: true })).toEqual(
      FORBIDDEN,
    );
    expect(
      await h["remoteImages.allowOne"](B, { docId: DOC, src: SRC }),
    ).toEqual(FORBIDDEN);
    expect(library.remoteImages(DOC)).toBe(false);
    expect(grants.has(B, DOC, SRC)).toBe(false);
  });

  test("allowOne grants that image to the window's page, and refuses what main never fetches", async () => {
    const handlers = create();
    const h = handlers.handlers;
    await h["doc.open"](A, { docId: DOC });
    expect(
      await h["remoteImages.allowOne"](A, { docId: DOC, src: SRC }),
    ).toEqual({ ok: true, value: null });
    expect(grants.has(A, DOC, SRC)).toBe(true);
    for (const src of [
      "http://127.0.0.1/x.png",
      "http://localhost:3000/x.png",
      "http://192.168.1.1/x.png",
      "https://user:pw@example.com/x.png",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
    ])
      expect(await h["remoteImages.allowOne"](A, { docId: DOC, src })).toEqual(
        REFUSED,
      );
    // A reload (or crash) forgets the page's grants; so does a close.
    handlers.forgetWindow(A);
    expect(grants.has(A, DOC, SRC)).toBe(false);
  });

  test("turning the consent off deletes a row that holds nothing else", async () => {
    library.setRemoteImages(DOC, true);
    library.setRemoteImages(DOC, false);
    expect(library.remoteImages(DOC)).toBe(false);
    const { conn } = library as unknown as { conn: SqliteDriver };
    expect(conn.prepare("SELECT * FROM doc_view").all()).toEqual([]);
    expect(() => library.setRemoteImages("nope", true)).toThrow();
  });
});

describe("the /_remote/ route", () => {
  const png = contractImage(3);
  const path = remoteImagePath(DOC, SRC);

  function deps(
    over: Partial<RemoteImageRouteDeps> = {},
  ): RemoteImageRouteDeps & { fetched: string[]; logged: string[] } {
    const fetched: string[] = [];
    const logged: string[] = [];
    return {
      holder: () => A,
      grants: new RemoteImageGrants(),
      consent: async () => false,
      fetch: async (src) => {
        fetched.push(src);
        return png;
      },
      log: (event) => logged.push(event),
      ...over,
      fetched,
      logged,
    };
  }

  test("refuses before any fetch without consent, a grant or an open document", async () => {
    const none = deps();
    expect(await readRemoteImage(path, none)).toEqual({
      ok: false,
      status: 403,
    });
    const closed = deps({ holder: () => undefined, consent: async () => true });
    expect(await readRemoteImage(path, closed)).toEqual({
      ok: false,
      status: 403,
    });
    const broken = deps({
      consent: () => Promise.reject(new Error("worker gone")),
    });
    expect((await readRemoteImage(path, broken)).ok).toBe(false);
    // Another window's grant doesn't count: only the holder's.
    const elsewhere = deps();
    elsewhere.grants.allow(B, DOC, SRC);
    expect((await readRemoteImage(path, elsewhere)).ok).toBe(false);
    for (const d of [none, closed, broken, elsewhere])
      expect(d.fetched).toEqual([]);
    expect(none.logged).toEqual(["remote_image_refused"]);
  });

  test("serves the sniffed image with the document's consent or the holder's grant", async () => {
    const consented = deps({ consent: async () => true });
    const served = await readRemoteImage(path, consented);
    expect(served).toEqual({ ok: true, body: png, contentType: "image/png" });
    expect(consented.fetched).toEqual([SRC]);
    const granted = deps();
    granted.grants.allow(A, DOC, SRC);
    expect((await readRemoteImage(path, granted)).ok).toBe(true);
    // The grant names that image only.
    const other = remoteImagePath(DOC, "https://images.example.com/b.png");
    expect((await readRemoteImage(other, granted)).ok).toBe(false);
  });

  test("malformed paths and srcs main never fetches are 404 without a fetch", async () => {
    const d = deps({ consent: async () => true });
    for (const bad of [
      "/_remote/",
      "/_remote",
      `/_remote/${DOC}`,
      `/_remote/${DOC}/`,
      `/_remote/not-a-uuid/${path.split("/").pop()}`,
      `${path}/extra`,
      `/_remote/${DOC}/%2e%2e`,
      `/_remote/${DOC}/a+b=`,
      remoteImagePath(DOC, "http://127.0.0.1:8080/x.png"),
      remoteImagePath(DOC, "http://[::1]/x.png"),
      remoteImagePath(DOC, "http://10.0.0.8/x.png"),
      remoteImagePath(DOC, "http://169.254.169.254/latest/meta-data"),
      remoteImagePath(DOC, "ftp://example.com/x.png"),
      remoteImagePath(DOC, "https://example.com/x.png".padEnd(5000, "x")),
    ])
      expect(await readRemoteImage(bad, d)).toEqual({ ok: false, status: 404 });
    expect(d.fetched).toEqual([]);
  });

  test("only the four image types are served: SVG, HTML and failures are 502", async () => {
    for (const body of [
      new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
      new TextEncoder().encode("<!doctype html><script>1</script>"),
      null,
    ]) {
      const d = deps({ consent: async () => true, fetch: async () => body });
      expect(await readRemoteImage(path, d)).toEqual({
        ok: false,
        status: 502,
      });
      expect(d.logged).toEqual(["remote_image_failed"]);
    }
    const thrown = deps({
      consent: async () => true,
      fetch: () => Promise.reject(new Error("offline")),
    });
    expect(await readRemoteImage(path, thrown)).toEqual({
      ok: false,
      status: 502,
    });
  });

  test("a loopback image is fetched only when the test hook allows it", async () => {
    const local = remoteImagePath(DOC, "http://127.0.0.1:4599/x.png");
    const d = deps({ consent: async () => true, allowLoopback: true });
    expect((await readRemoteImage(local, d)).ok).toBe(true);
  });

  test("headers: the sniffed type, nosniff, same-origin, no referrer", () => {
    expect(remoteImageHeaders("image/png")).toEqual({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=3600",
      "cross-origin-resource-policy": "same-origin",
      "referrer-policy": "no-referrer",
    });
  });
});
