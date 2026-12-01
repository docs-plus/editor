/**
 * Remote images on desktop (OF2 follow-up; UX §5.3 "Remote images
 * blocked"): the `remoteImages.*` channels' guards and holder checks, the
 * consent stored in `doc_view.remote_images`, main's per-window tokens, the
 * `/_remote/` route, which refuses before any fetch unless the token's
 * window holds the document and its consent is on or that window loaded
 * the image, and the fetch limits.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  limitFetches,
  RemoteImageGrants,
  type RemoteImageRouteDeps,
  readRemoteImage,
  remoteImageHeaders,
  tokenWindow,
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
    const first = await h["remoteImages.get"](A, { docId: DOC });
    expect(first).toEqual({
      ok: true,
      value: { on: false, token: grants.tokenFor(A, DOC) },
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
      value: { on: true, token: grants.tokenFor(B, DOC) },
    });
  });

  test("tokens are random per window and document, and a page reset forgets them", async () => {
    const handlers = create();
    const h = handlers.handlers;
    await h["doc.open"](A, { docId: DOC });
    await h["doc.open"](A, { docId: OTHER });
    const token = (await h["remoteImages.get"](A, { docId: DOC })) as {
      value: { token: string };
    };
    const other = (await h["remoteImages.get"](A, { docId: OTHER })) as {
      value: { token: string };
    };
    expect(token.value.token).toMatch(/^[0-9a-f]{32}$/);
    expect(other.value.token).not.toBe(token.value.token);
    expect(grants.resolve(token.value.token)).toEqual({
      windowId: A,
      docId: DOC,
    });
    handlers.forgetWindow(A);
    expect(grants.resolve(token.value.token)).toBeNull();
    expect(grants.tokenFor(A, DOC)).not.toBe(token.value.token);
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
      "http://localhost./x.png",
      "http://router/x.png",
      "http://metadata.google.internal/",
      "http://[64:ff9b::a9fe:a9fe]/x.png",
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

  function deps(
    over: Partial<RemoteImageRouteDeps> = {},
  ): RemoteImageRouteDeps & { fetched: string[]; logged: string[] } {
    const fetched: string[] = [];
    const logged: string[] = [];
    return {
      holds: (docId, windowId) => docId === DOC && windowId === A,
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
  const pathFor = (d: RemoteImageRouteDeps, src = SRC, window = A) =>
    remoteImagePath(d.grants.tokenFor(window, DOC), src);

  test("refuses before any fetch without consent, a grant, a live token or the document held", async () => {
    const none = deps();
    expect(await readRemoteImage(pathFor(none), none)).toEqual({
      ok: false,
      status: 403,
    });
    const closed = deps({ holds: () => false, consent: async () => true });
    expect((await readRemoteImage(pathFor(closed), closed)).ok).toBe(false);
    const broken = deps({
      consent: () => Promise.reject(new Error("worker gone")),
    });
    expect((await readRemoteImage(pathFor(broken), broken)).ok).toBe(false);
    // A token main never gave, or one forgotten with its page.
    const unknown = deps({ consent: async () => true });
    const stale = pathFor(unknown);
    unknown.grants.forgetWindow(A);
    expect((await readRemoteImage(stale, unknown)).ok).toBe(false);
    expect(
      (
        await readRemoteImage(
          remoteImagePath("0".repeat(32), SRC),
          deps({ consent: async () => true }),
        )
      ).ok,
    ).toBe(false);
    // Another window's token: that window doesn't hold the document.
    const elsewhere = deps({ consent: async () => true });
    expect(
      (await readRemoteImage(pathFor(elsewhere, SRC, B), elsewhere)).ok,
    ).toBe(false);
    for (const d of [none, closed, broken, unknown, elsewhere])
      expect(d.fetched).toEqual([]);
    expect(none.logged).toEqual(["remote_image_refused"]);
  });

  test("serves the sniffed image with the document's consent or the window's grant", async () => {
    const consented = deps({ consent: async () => true });
    expect(await readRemoteImage(pathFor(consented), consented)).toEqual({
      ok: true,
      body: png,
      contentType: "image/png",
    });
    expect(consented.fetched).toEqual([SRC]);
    const granted = deps();
    granted.grants.allow(A, DOC, SRC);
    expect((await readRemoteImage(pathFor(granted), granted)).ok).toBe(true);
    // The grant names that image only.
    const other = pathFor(granted, "https://images.example.com/b.png");
    expect((await readRemoteImage(other, granted)).ok).toBe(false);
  });

  test("tokenWindow names the window a path's token was given to", () => {
    const d = deps();
    expect(tokenWindow(pathFor(d, SRC, B), d.grants)).toBe(B);
    expect(tokenWindow(remoteImagePath("f".repeat(32), SRC), d.grants)).toBe(
      null,
    );
    expect(tokenWindow("/_remote/x", d.grants)).toBe(null);
  });

  test("malformed paths and srcs main never fetches are 404 without a fetch", async () => {
    const d = deps({ consent: async () => true });
    const token = d.grants.tokenFor(A, DOC);
    for (const bad of [
      "/_remote/",
      "/_remote",
      `/_remote/${token}`,
      `/_remote/${token}/`,
      `/_remote/${DOC}/${pathFor(d).split("/").pop()}`,
      `${pathFor(d)}/extra`,
      `/_remote/${token}/%2e%2e`,
      `/_remote/${token}/a+b=`,
      pathFor(d, "http://127.0.0.1:8080/x.png"),
      pathFor(d, "http://[::1]/x.png"),
      pathFor(d, "http://10.0.0.8/x.png"),
      pathFor(d, "http://169.254.169.254/latest/meta-data"),
      pathFor(d, "http://localhost./x.png"),
      pathFor(d, "http://printer.local/x.png"),
      pathFor(d, `${"app://tinydocy"}/_remote/${token}/aGk`),
      pathFor(d, "ftp://example.com/x.png"),
      pathFor(d, "https://example.com/x.png".padEnd(5000, "x")),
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
      expect(await readRemoteImage(pathFor(d), d)).toEqual({
        ok: false,
        status: 502,
      });
      expect(d.logged).toEqual(["remote_image_failed"]);
    }
    const thrown = deps({
      consent: async () => true,
      fetch: () => Promise.reject(new Error("offline")),
    });
    expect(await readRemoteImage(pathFor(thrown), thrown)).toEqual({
      ok: false,
      status: 502,
    });
  });

  test("the test hook's one host:port is fetched, another port is not", async () => {
    const d = deps({
      consent: async () => true,
      exemptAuthority: "127.0.0.1:4599",
    });
    expect(
      (await readRemoteImage(pathFor(d, "http://127.0.0.1:4599/x.png"), d)).ok,
    ).toBe(true);
    expect(
      (await readRemoteImage(pathFor(d, "http://127.0.0.1:4600/x.png"), d)).ok,
    ).toBe(false);
  });

  test("headers: the sniffed type, nosniff, no-store, same-origin, no referrer", () => {
    expect(remoteImageHeaders("image/png")).toEqual({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "cross-origin-resource-policy": "same-origin",
      "referrer-policy": "no-referrer",
    });
  });
});

describe("limitFetches", () => {
  function gate() {
    const started: string[] = [];
    const release = new Map<string, (bytes: Uint8Array | null) => void>();
    const fetch = (src: string) =>
      new Promise<Uint8Array | null>((resolve) => {
        started.push(src);
        release.set(src, resolve);
      });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    return { started, release, fetch, settle };
  }
  const limits = { global: 3, perDocument: 2, queuedPerDocument: 3 };

  test("one fetch per src in flight, however many ask", async () => {
    const g = gate();
    const run = limitFetches(g.fetch, limits);
    const a = run("s1", "d1");
    const b = run("s1", "d2");
    expect(a).toBe(b);
    expect(g.started).toEqual(["s1"]);
    g.release.get("s1")?.(new Uint8Array([1]));
    expect(await b).toEqual(new Uint8Array([1]));
  });

  test("caps fetches per document and in all, and runs the queue in order", async () => {
    const g = gate();
    const run = limitFetches(g.fetch, limits);
    const d1 = ["a", "b", "c"].map((src) => run(src, "d1"));
    const d2 = ["x", "y"].map((src) => run(src, "d2"));
    expect(g.started).toEqual(["a", "b", "x"]);
    g.release.get("a")?.(null);
    await g.settle();
    expect(g.started).toEqual(["a", "b", "x", "c"]);
    g.release.get("x")?.(null);
    await g.settle();
    expect(g.started).toEqual(["a", "b", "x", "c", "y"]);
    for (const src of ["b", "c", "y"]) g.release.get(src)?.(null);
    await Promise.all([...d1, ...d2]);
  });

  test("a document past its queue fails at once", async () => {
    const g = gate();
    const run = limitFetches(g.fetch, limits);
    for (const src of ["a", "b", "c", "d", "e"]) void run(src, "d1");
    expect(await run("f", "d1")).toBeNull();
    expect(g.started).toEqual(["a", "b"]);
  });
});
