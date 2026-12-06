/**
 * W10: `IdbSecretStore` keeps the web library's shares in `remotes`, with
 * the checks desktop's storage worker makes (`remotes.ts`), and the shared
 * share client (`lib/sharing/share-client.ts`) runs over it against the
 * real share HTTP API, in-process: the page makes the secrets, only hashes
 * reach the server, and the library origin is the one CORS allows.
 */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { DocStoreError } from "@/lib/platform/doc-store";
import {
  IdbSecretStore,
  idbShareLibrary,
} from "@/lib/platform/web/library/idb-secret-store";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import {
  bumpRev,
  createLibraryDoc,
} from "@/lib/platform/web/library/library-docs";
import { STORES } from "@/lib/platform/web/library/library-schema";
import { createFailedTokenLimiter } from "@/lib/sharing/failed-tokens";
import { parseLinkFragment } from "@/lib/sharing/link";
import {
  createShareClient,
  PLAIN_SEALER,
  type PutRemote,
} from "@/lib/sharing/share-client";
import { createShareHttp, type ServerInfo } from "@/lib/sharing/share-http";
import { linkSecret, viewFrom } from "@/lib/sharing/share-keys";
import { getShare, recordShareStored } from "@/lib/sharing/share-store";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import { createShareDb } from "@/tests/helpers/share-db";

const SERVER = "wss://ws.share.test";
const LIBRARY_ORIGIN = "https://tiny.docs.plus";
const IP = "203.0.113.9";
const DAY_MS = 24 * 60 * 60 * 1000;
const SHARE_ID = "7f3a1c2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f";
const OTHER_ID = "0a1b2c3d-4e5f-4a6b-9c8d-7e6f5a4b3c2d";
const INFO: ServerInfo = {
  apiVersion: 1,
  serverVersion: "test",
  serverSchema: 3,
  minClientSchema: 3,
  minDesktopSchema: 3,
  allowedSchemas: [3],
  maxDocBytes: 2_097_152,
  maxFrameBytes: 2_097_152,
  yjsFormat: 1,
  features: { shares: "on" },
};

let library: LibraryDb;
let secrets: IdbSecretStore;
let db: Database;

beforeEach(async () => {
  library = await createFakeBrowser().open();
  secrets = new IdbSecretStore(library, () => 1_000);
  db = createShareDb();
});
afterEach(() => {
  library.close();
  db.close();
});

const newDoc = async () => (await createLibraryDoc(library)).id;

function remote(docId: string, overrides: Partial<PutRemote> = {}): PutRemote {
  return {
    docId,
    server: SERVER,
    shareId: SHARE_ID,
    role: "edit",
    status: "live",
    statusReason: null,
    secrets: {
      edit: new Uint8Array(16).fill(1),
      view: null,
      owner: new Uint8Array(16).fill(2),
    },
    ...overrides,
  };
}

/** The `DocStoreError` code a write fails with, or null when it succeeds. */
const codeOf = (write: Promise<unknown>) =>
  write.then(
    () => null,
    (error: unknown) => (error instanceof DocStoreError ? error.code : "other"),
  );

describe("IdbSecretStore", () => {
  test("stores a share; row reads never carry a secret", async () => {
    const id = await newDoc();
    await secrets.putRemote(remote(id));
    const row = await secrets.getRemote(id);
    expect(row).toEqual({
      docId: id,
      server: SERVER,
      shareId: SHARE_ID,
      role: "edit",
      owner: true,
      status: "live",
      statusReason: null,
    });
    expect(JSON.stringify(await secrets.listRemotes())).not.toContain("secret");
    expect(await secrets.remoteSecrets(id)).toEqual({
      edit: new Uint8Array(16).fill(1),
      view: null,
      owner: new Uint8Array(16).fill(2),
    });
    expect(
      await secrets.findRemote({ server: SERVER, shareId: SHARE_ID }),
    ).toEqual({ docId: id, trashed: false });
    expect(
      await secrets.findRemote({
        server: "wss://other.test",
        shareId: SHARE_ID,
      }),
    ).toBeNull();
    expect(await secrets.protection()).toBe("plain_text");
  });

  test("checks every field as desktop storage does", async () => {
    const id = await newDoc();
    const bad: Partial<PutRemote>[] = [
      { server: "https://ws.share.test/path" },
      { shareId: "not-a-uuid" },
      { role: "admin" as never },
      { status: "paused", statusReason: "busy" },
      { status: "live", statusReason: "stopped" },
      { secrets: { edit: new Uint8Array(3), view: null, owner: null } },
      { secrets: { edit: null, view: null, owner: null } },
      {
        role: "view",
        secrets: {
          edit: new Uint8Array(16),
          view: new Uint8Array(32),
          owner: null,
        },
      },
    ];
    for (const overrides of bad)
      expect(await codeOf(secrets.putRemote(remote(id, overrides)))).toBe(
        "invalid_argument",
      );
    expect(await codeOf(secrets.putRemote(remote("missing")))).toBe(
      "not_found",
    );
    expect(await secrets.listRemotes()).toEqual([]);
  });

  test("one share, one document; a template or a trashed document is never shared", async () => {
    const a = await newDoc();
    const b = await newDoc();
    await secrets.putRemote(remote(a));
    expect(await codeOf(secrets.putRemote(remote(b)))).toBe("invalid_argument");
    const template = (await createLibraryDoc(library, { kind: "template" })).id;
    expect(await codeOf(secrets.putRemote(remote(template)))).toBe(
      "invalid_argument",
    );
    await library.run(
      [STORES.docs, STORES.meta],
      "readwrite",
      "strict",
      (tx) => {
        const docs = tx.objectStore(STORES.docs);
        const request = docs.get(b);
        request.onsuccess = () =>
          docs.put({ ...request.result, trashed_at: 5 });
        bumpRev(tx);
      },
    );
    expect(
      await codeOf(secrets.putRemote(remote(b, { shareId: OTHER_ID }))),
    ).toBe("not_found");
  });

  test("a status change or delete names its share: a late one for an older share changes nothing", async () => {
    const id = await newDoc();
    await secrets.putRemote(remote(id));
    expect(
      await codeOf(
        secrets.setRemoteStatus({
          docId: id,
          status: "ended",
          statusReason: "stopped",
          shareId: OTHER_ID,
        }),
      ),
    ).toBe("not_found");
    await secrets.deleteRemote({ docId: id, shareId: OTHER_ID });
    expect((await secrets.getRemote(id))?.status).toBe("live");
    await secrets.setRemoteStatus({
      docId: id,
      status: "paused",
      statusReason: "too_large",
      shareId: SHARE_ID,
    });
    expect(await secrets.getRemote(id)).toMatchObject({
      status: "paused",
      statusReason: "too_large",
    });
    await secrets.forget(id);
    expect(await secrets.getRemote(id)).toBeNull();
    expect(await secrets.get(id, "owner")).toBeNull();
  });

  test("SecretStore: replaces one secret of a row, refused without a row", async () => {
    const id = await newDoc();
    expect(await codeOf(secrets.put(id, "edit", new Uint8Array(16)))).toBe(
      "not_found",
    );
    await secrets.putRemote(remote(id));
    await secrets.put(id, "owner", new Uint8Array(16).fill(9));
    expect(await secrets.get(id, "owner")).toEqual(new Uint8Array(16).fill(9));
    expect(await codeOf(secrets.put(id, "view", new Uint8Array(16)))).toBe(
      "invalid_argument",
    );
  });
});

/** The share HTTP API, in-process, allowing the library's origin only. */
function shareHttp() {
  return createShareHttp({
    db,
    mode: "on",
    allowedOrigins: [LIBRARY_ORIGIN],
    limits: {
      maxTotalShares: 100,
      expiryMs: 30 * DAY_MS,
      mutationsPerMinute: 1000,
      readsPerMinute: 1000,
      creationsPerHourPerIp: 100,
      creationsPerHour: 1000,
      minSchema: 3,
      maxSchema: 3,
      reportsPerHourPerIp: 100,
      reportsPerHour: 1000,
      reportsPerShare: 100,
    },
    info: INFO,
    closeDocument: () => undefined,
    ipHashKey: "k",
    auth: {
      db,
      mode: "on",
      expiryMs: 30 * DAY_MS,
      failedTokens: createFailedTokenLimiter({ perShare: 30, perPrefix: 30 }),
    },
  });
}

/** A browser's request: it always carries the page's `Origin`. */
function browserFetch(origin: string, sent: string[] = []) {
  const http = shareHttp();
  return async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    headers.set("origin", origin);
    sent.push(
      `${url} ${headers.get("authorization") ?? ""} ${init.body ?? ""}`,
    );
    return http.handle(new Request(url, { ...init, headers }), IP);
  };
}

function client(origin = LIBRARY_ORIGIN, sent: string[] = []) {
  return createShareClient({
    fetch: browserFetch(origin, sent),
    library: idbShareLibrary(secrets, library, {
      createDoc: newDoc,
      discardDoc: async (id) => {
        await library.run([STORES.docs], "readwrite", "strict", (tx) => {
          tx.objectStore(STORES.docs).delete(id);
        });
      },
    }),
    sealer: PLAIN_SEALER,
    server: SERVER,
    linkHost: "tiny.docs.plus",
    schema: 3,
    sleep: async () => undefined,
    commitPolls: 2,
  });
}

/** Every text form a secret could leak in. */
const forms = (bytes: Uint8Array) => [
  linkSecret(bytes),
  Buffer.from(bytes).toString("base64"),
  Buffer.from(bytes).toString("hex"),
];

describe("the share client over IndexedDB (W10)", () => {
  test("share from the library: pending, then live once stored; only hashes leave the page", async () => {
    const sent: string[] = [];
    const shares = client(LIBRARY_ORIGIN, sent);
    const id = await newDoc();
    const begun = await shares.begin(id);
    if (!begun.ok) throw new Error(begun.code);
    const row = await secrets.getRemote(id);
    expect(row?.status).toBe("pending");
    expect(await shares.links(id)).toEqual({ ok: false, code: "not_found" });

    recordShareStored(db, row?.shareId ?? "", 100);
    expect((await shares.commit(id)).ok).toBe(true);
    expect((await secrets.getRemote(id))?.status).toBe("live");

    const links = await shares.links(id);
    if (!links.ok) throw new Error(links.code);
    expect(links.value.map((link) => link.role)).toEqual(["edit", "view"]);
    for (const link of links.value)
      expect(parseLinkFragment(new URL(link.url).hash).kind).toBe(link.role);

    // Neither the server's rows nor any request carried a raw secret.
    const stored = await secrets.remoteSecrets(id);
    const e = stored?.edit as Uint8Array;
    const owner = stored?.owner as Uint8Array;
    const dump = JSON.stringify(
      db.query("SELECT * FROM shares").all(),
      (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v),
    );
    for (const secret of [...forms(e), ...forms(await viewFrom(e))]) {
      expect(dump).not.toContain(secret);
      expect(sent.join("\n")).not.toContain(secret);
    }
    // The owner secret travels only as the bearer token of owner calls.
    for (const secret of forms(owner)) expect(dump).not.toContain(secret);
  });

  test("Stop sharing ends it for everyone and forgets the secrets", async () => {
    const shares = client();
    const id = await newDoc();
    await shares.begin(id);
    const shareId = (await secrets.getRemote(id))?.shareId ?? "";
    recordShareStored(db, shareId, 10);
    await shares.commit(id);
    expect(await shares.stopSharing(id)).toEqual({ ok: true, value: null });
    expect(await secrets.getRemote(id)).toBeNull();
    expect(getShare(db, shareId)?.status).toBe("ended");
  });

  test("a stop-sharing key (the owner token) stops a share this library no longer holds", async () => {
    const shares = client();
    const id = await newDoc();
    await shares.begin(id);
    const shareId = (await secrets.getRemote(id))?.shareId ?? "";
    recordShareStored(db, shareId, 10);
    await shares.commit(id);
    const owner = (await secrets.remoteSecrets(id))?.owner as Uint8Array;
    // Evicted: the row is gone, the key was saved.
    await secrets.forget(id);
    // A wrong key never reads as stopped, though the server answers it
    // as it answers an unknown share.
    expect(
      await shares.stopWithKey(shareId, linkSecret(new Uint8Array(16))),
    ).toEqual({ ok: false, code: "not_found" });
    expect(getShare(db, shareId)?.status).toBe("committed");
    expect(await shares.stopWithKey(shareId, linkSecret(owner))).toEqual({
      ok: true,
      value: "stopped",
    });
    expect(getShare(db, shareId)?.status).toBe("ended");
    expect(await shares.stopWithKey(shareId, linkSecret(owner))).toEqual({
      ok: true,
      value: "already_ended",
    });
  });

  test("join: a second library joins with the link's secret only", async () => {
    const shares = client();
    const id = await newDoc();
    await shares.begin(id);
    const shareId = (await secrets.getRemote(id))?.shareId ?? "";
    recordShareStored(db, shareId, 10);
    await shares.commit(id);
    const links = await shares.links(id);
    if (!links.ok) throw new Error(links.code);
    const edit = links.value.find((link) => link.role === "edit");
    const fragment = parseLinkFragment(new URL(edit?.url ?? "").hash);
    if (fragment.kind !== "edit") throw new Error(fragment.kind);

    // Another browser: its own library.
    const other = await createFakeBrowser().open();
    const otherSecrets = new IdbSecretStore(other);
    const joiner = createShareClient({
      fetch: browserFetch(LIBRARY_ORIGIN),
      library: idbShareLibrary(otherSecrets, other, {
        createDoc: async () => (await createLibraryDoc(other)).id,
        discardDoc: async () => undefined,
      }),
      sealer: PLAIN_SEALER,
      server: SERVER,
      linkHost: "tiny.docs.plus",
      schema: 3,
    });
    try {
      const joined = await joiner.join({
        shareId,
        role: "edit",
        secret: fragment.secret,
      });
      if (!joined.ok) throw new Error(joined.code);
      expect(joined.value.existing).toBe(false);
      expect(await otherSecrets.getRemote(joined.value.docId)).toMatchObject({
        shareId,
        role: "edit",
        owner: false,
        status: "live",
      });
      expect(
        await otherSecrets.remoteSecrets(joined.value.docId),
      ).toMatchObject({ view: null, owner: null });
      // The same link again opens the same document.
      expect(
        await joiner.join({ shareId, role: "edit", secret: fragment.secret }),
      ).toEqual({
        ok: true,
        value: { docId: joined.value.docId, existing: true },
      });
    } finally {
      other.close();
    }
  });

  test("CORS: a page on an origin the server doesn't allow can't create a share", async () => {
    const shares = client("https://evil.example");
    const id = await newDoc();
    expect(await shares.begin(id)).toEqual({ ok: false, code: "forbidden" });
    expect(await secrets.getRemote(id)).toBeNull();
    expect(db.query("SELECT COUNT(*) AS n FROM shares").get()).toEqual({
      n: 0,
    });
  });
});
