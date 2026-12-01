/**
 * P4.4a: main's share service against the real share HTTP API
 * (`lib/sharing/share-http.ts`) and a real library, in-process. The link
 * exists only once the server commits; a pending share is recorded before
 * anything uploads, so its owner secret survives a crash, and it is
 * stopped on Cancel or at the next start. The server and the logs never
 * see a raw secret.
 */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { createSealer } from "@/desktop/main/secret-sealer";
import {
  authEditFrom,
  keysFrom,
  makeShareKeys,
  viewFrom,
} from "@/desktop/main/share-crypto";
import { createShareService } from "@/desktop/main/share-service";
import type { Library } from "@/desktop/storage/engine/library";
import { dispatch } from "@/desktop/storage/protocol";
import { HKDF_LABELS } from "@/lib/crypto/labels";
import { createFailedTokenLimiter } from "@/lib/sharing/failed-tokens";
import { parseLinkFragment } from "@/lib/sharing/link";
import { createShareHttp, type ServerInfo } from "@/lib/sharing/share-http";
import { getShare, recordShareStored } from "@/lib/sharing/share-store";
import { createShareDb } from "@/tests/helpers/share-db";
import { makeShareSecrets } from "@/tests/helpers/share-secrets";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const SERVER = "wss://ws.share.test";
const IP = "203.0.113.7";
const DAY_MS = 24 * 60 * 60 * 1000;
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

/** A sealer whose output is plainly not the secret (the real one is `safeStorage`). */
const fakeSafe = {
  available: true,
  isEncryptionAvailable() {
    return this.available;
  },
  encryptString: (plain: string) =>
    Buffer.from(`sealed:${[...plain].reverse().join("")}`),
  decryptString: (sealed: Buffer) =>
    [...sealed.toString().slice("sealed:".length)].reverse().join(""),
};

let temp: ReturnType<typeof createTempDir>;
let library: Library;
let db: Database;
let logs: string[];

beforeEach(() => {
  temp = createTempDir();
  library = openTestLibrary(temp.dir, createTestHost(createClock()));
  db = createShareDb();
  logs = [];
  fakeSafe.available = true;
});
afterEach(() => {
  library.shutdown();
  temp.cleanUp();
  db.close();
});

let nextId = 1;
const call = (async (op: string, args: unknown) => {
  const result = dispatch(library, { id: nextId++, op, args } as never);
  if (!result.ok)
    throw Object.assign(new Error(result.error.message), {
      code: result.error.code,
    });
  return result.value;
}) as never;

/** The share API straight, for fetch wrappers that hold one request. */
function direct(url: string, init: RequestInit): Promise<Response> {
  return directHttp().handle(new Request(url, init), IP);
}

function service(
  options: {
    mode?: "on" | "off";
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
    polls?: number;
  } = {},
) {
  const http = directHttp(options.mode);
  return createShareService({
    fetch:
      options.fetch ?? ((url, init) => http.handle(new Request(url, init), IP)),
    call,
    sealer: createSealer(fakeSafe, "darwin"),
    server: SERVER,
    linkHost: "tiny.docs.plus",
    schema: 3,
    sleep: async () => undefined,
    commitPolls: options.polls ?? 3,
    log: (event, fields) => logs.push(JSON.stringify({ event, fields })),
  });
}

function directHttp(mode: "on" | "off" = "on") {
  return createShareHttp({
    db,
    // With HOCUS_SHARES=off the server still answers /api/info, saying off.
    mode: "on",
    allowedOrigins: [],
    limits: {
      maxTotalShares: 100,
      expiryMs: 30 * DAY_MS,
      mutationsPerMinute: 1000,
      readsPerMinute: 1000,
      creationsPerHourPerIp: 100,
      creationsPerHour: 1000,
      minSchema: 3,
      maxSchema: 3,
    },
    info: { ...INFO, features: { shares: mode } },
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

/** Every text form a secret could leak in. */
function forms(bytes: Uint8Array): string[] {
  const buffer = Buffer.from(bytes);
  return [
    buffer.toString("base64url"),
    buffer.toString("base64"),
    buffer.toString("hex"),
  ];
}

function serverDump(): string {
  return JSON.stringify(
    db.query("SELECT * FROM shares").all(),
    (_key, value) =>
      value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value,
  );
}

describe("share-crypto (seam S1)", () => {
  test("derives what the test helper and the registry derive", () => {
    const helper = makeShareSecrets();
    const keys = keysFrom(
      new Uint8Array(helper.e),
      new Uint8Array(helper.owner),
    );
    expect(keys.authEdit).toBe(helper.authEdit);
    expect(keys.authView).toBe(helper.authView);
    expect(keys.ownerToken).toBe(helper.ownerToken);
    expect(keys.hashes).toEqual(helper.hashes);
    expect(Buffer.from(viewFrom(keys.e)).equals(helper.view)).toBe(true);
    expect(authEditFrom(keys.e)).toBe(helper.authEdit);
    expect(HKDF_LABELS.view).toBe("tinydocy/view/v1");
  });

  test("fresh secrets are 16 random bytes each, never derived from each other", () => {
    const a = makeShareKeys();
    const b = makeShareKeys();
    expect(a.e.byteLength).toBe(16);
    expect(a.owner.byteLength).toBe(16);
    expect(Buffer.from(a.e)).not.toEqual(Buffer.from(b.e));
    expect(Buffer.from(a.owner)).not.toEqual(Buffer.from(a.e));
    expect(new Set(Object.values(a.hashes)).size).toBe(3);
    expect(() => keysFrom(new Uint8Array(8), new Uint8Array(16))).toThrow();
  });
});

describe("the sealer", () => {
  test("seals so the bytes aren't the secret, and opens them back", () => {
    const sealer = createSealer(fakeSafe, "darwin");
    const secret = new Uint8Array([1, 2, 3, 4]);
    const sealed = sealer.seal(secret);
    expect(Buffer.from(sealed).toString()).not.toContain(
      Buffer.from(secret).toString("base64url"),
    );
    expect(sealer.open(sealed)).toEqual(secret);
  });

  test("refuses with no encryption, and reports Linux's plain-text fallback", () => {
    fakeSafe.available = false;
    expect(() =>
      createSealer(fakeSafe, "darwin").seal(new Uint8Array(1)),
    ).toThrow("secrets_unavailable");
    const linux = (backend: string) =>
      createSealer(
        { ...fakeSafe, getSelectedStorageBackend: () => backend },
        "linux",
      ).protection();
    expect(linux("basic_text")).toBe("plain_text");
    expect(linux("gnome_libsecret")).toBe("os_keychain");
    expect(createSealer(fakeSafe, "win32").protection()).toBe("os_keychain");
  });
});

describe("going live", () => {
  test("pending at mint, live only after the server's first store", async () => {
    const shares = service();
    const { id } = library.createDoc();
    const begun = await shares.begin(id);
    if (!begun.ok) throw new Error(begun.code);
    expect(begun.value.role).toBe("edit");
    expect(begun.value.documentName).toMatch(/^share:[0-9a-f-]{36}$/);
    const row = library.getRemote(id);
    expect(row?.status).toBe("pending");
    // No link exists while pending.
    expect(await shares.links(id)).toEqual({ ok: false, code: "not_found" });

    // Not stored yet: commit waits, then reports offline, still pending.
    expect(await shares.commit(id)).toEqual({ ok: false, code: "offline" });
    expect(library.getRemote(id)?.status).toBe("pending");

    // The upload (P4.4b) stores the document: the share commits.
    recordShareStored(db, row?.shareId ?? "", 100);
    const committed = await shares.commit(id);
    expect(committed).toEqual({
      ok: true,
      value: {
        docId: id,
        server: SERVER,
        shareId: row?.shareId ?? "",
        role: "edit",
        owner: true,
      },
    });
    expect(library.getRemote(id)?.status).toBe("live");

    // The links parse back to their roles; the connection token is the edit one.
    const links = await shares.links(id);
    if (!links.ok) throw new Error(links.code);
    expect(links.value.map((link) => link.role)).toEqual(["edit", "view"]);
    for (const link of links.value) {
      const url = new URL(link.url);
      expect(url.host).toBe("tiny.docs.plus");
      expect(url.pathname).toBe(`/s/${row?.shareId}`);
      expect(parseLinkFragment(url.hash.slice(1)).kind).toBe(link.role);
    }
    const connection = await shares.connection(id);
    expect(connection).toMatchObject({
      ok: true,
      value: { token: begun.value.token },
    });

    // The server and the logs never saw a raw secret.
    const sealed = library.remoteSecrets(id);
    const e = createSealer(fakeSafe, "darwin").open(sealed?.edit as Uint8Array);
    const owner = createSealer(fakeSafe, "darwin").open(
      sealed?.owner as Uint8Array,
    );
    for (const secret of [
      ...forms(e),
      ...forms(viewFrom(e)),
      ...forms(owner),
    ]) {
      expect(serverDump()).not.toContain(secret);
      expect(logs.join("\n")).not.toContain(secret);
    }
    expect(logs.join("\n")).not.toContain(begun.value.token);
  });

  test("Cancel stops the pending share and forgets it; a second share may start", async () => {
    const shares = service();
    const { id } = library.createDoc();
    const begun = await shares.begin(id);
    expect(begun.ok).toBe(true);
    expect(await shares.begin(id)).toEqual({ ok: false, code: "forbidden" });
    const shareId = library.getRemote(id)?.shareId ?? "";
    await shares.cancel(id);
    expect(library.getRemote(id)).toBeNull();
    expect(getShare(db, shareId)?.status).toBe("ended");
    expect((await shares.begin(id)).ok).toBe(true);
  });

  test("a share left pending by a quit or crash is stopped at the next start, even if committed", async () => {
    const shares = service();
    const a = library.createDoc();
    const b = library.createDoc();
    await shares.begin(a.id);
    await shares.begin(b.id);
    // The server stored one before the app died: still never published.
    recordShareStored(db, library.getRemote(a.id)?.shareId ?? "", 10);
    const ids = [a.id, b.id].map((id) => library.getRemote(id)?.shareId ?? "");
    const restarted = service();
    expect(await restarted.recoverPending()).toBe(2);
    expect(library.listRemotes()).toEqual([]);
    for (const shareId of ids)
      expect(getShare(db, shareId)?.status).toBe("ended");
  });

  test("a committed share is never cancelled by Cancel or recovery", async () => {
    const shares = service();
    const { id } = library.createDoc();
    await shares.begin(id);
    recordShareStored(db, library.getRemote(id)?.shareId ?? "", 10);
    await shares.commit(id);
    await shares.cancel(id);
    expect(await shares.recoverPending()).toBe(0);
    expect(library.getRemote(id)?.status).toBe("live");
  });

  test("nothing is created when sharing is off, secrets can't be sealed, or the server can't be reached", async () => {
    const { id } = library.createDoc();
    expect(await service({ mode: "off" }).begin(id)).toEqual({
      ok: false,
      code: "shares_off",
    });
    fakeSafe.available = false;
    await expect(service().begin(id)).rejects.toThrow("secrets_unavailable");
    fakeSafe.available = true;
    const portal = async () =>
      new Response("<html>Sign in to Wi-Fi</html>", {
        headers: { "content-type": "text/html" },
      });
    expect(await service({ fetch: portal }).begin(id)).toEqual({
      ok: false,
      code: "captive",
    });
    const tls = async () => {
      throw new Error("net::ERR_CERT_AUTHORITY_INVALID");
    };
    expect(await service({ fetch: tls }).begin(id)).toEqual({
      ok: false,
      code: "captive",
    });
    const down = async () => {
      throw new Error("net::ERR_INTERNET_DISCONNECTED");
    };
    expect(await service({ fetch: down }).begin(id)).toEqual({
      ok: false,
      code: "offline",
    });
    expect(library.getRemote(id)).toBeNull();
    expect(db.query("SELECT COUNT(*) AS n FROM shares").get()).toEqual({
      n: 0,
    });
  });
});

describe("never losing an owner secret (#304 review)", () => {
  test("a commit that loses the network after the server committed keeps the row pending", async () => {
    const shares = service();
    const { id } = library.createDoc();
    await shares.begin(id);
    const shareId = library.getRemote(id)?.shareId ?? "";
    recordShareStored(db, shareId, 10);
    for (const mode of ["throw", "html"] as const) {
      const down = service({
        fetch: async () => {
          if (mode === "throw")
            throw new Error("net::ERR_INTERNET_DISCONNECTED");
          return new Response("<html>portal</html>", {
            headers: { "content-type": "text/html" },
          });
        },
      });
      const result = await down.commit(id);
      expect(result.ok).toBe(false);
      expect(library.getRemote(id)?.status).toBe("pending");
      expect(library.remoteSecrets(id)?.owner).not.toBeNull();
      // Cancel can't reach the server either: the row stays for later.
      expect(await down.cancel(id)).toBe(false);
      expect(library.getRemote(id)?.status).toBe("pending");
    }
    // Back online: the next start stops it with the kept secret.
    expect(await shares.recoverPending()).toBe(1);
    expect(getShare(db, shareId)?.status).toBe("ended");
    expect(library.getRemote(id)).toBeNull();
  });

  test("a stop racing a reset can't delete the new share's row (#304 re-review)", async () => {
    const shares = service();
    const { id } = library.createDoc();
    await shares.begin(id);
    recordShareStored(db, library.getRemote(id)?.shareId ?? "", 10);
    await shares.commit(id);
    // Hold stop's DELETE in flight, then try to reset meanwhile.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = service({
      fetch: async (url, init) => {
        if (init.method === "DELETE") await held;
        return direct(url, init);
      },
    });
    const stopping = slow.stopSharing(id);
    expect(await slow.resetLink(id)).toEqual({ ok: false, code: "forbidden" });
    release();
    expect(await stopping).toEqual({ ok: true, value: null });
    expect(library.getRemote(id)).toBeNull();
  });

  test("a late commit for an earlier share never touches the next one's row", async () => {
    const { id } = library.createDoc();
    const first = service();
    await first.begin(id);
    const shareA = library.getRemote(id)?.shareId ?? "";
    recordShareStored(db, shareA, 10);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = service({
      fetch: async (url, init) => {
        if (url.includes("/status")) await held;
        return direct(url, init);
      },
      polls: 1,
    });
    const committing = slow.commit(id);
    // Meanwhile: Cancel A (refused: committed shares stay), so stop it, and share B.
    await new Promise((resolve) => setTimeout(resolve, 0));
    db.query("UPDATE shares SET status = 'pending' WHERE share_id = ?").run(
      shareA,
    );
    expect(await first.cancel(id)).toBe(true);
    await first.begin(id);
    const shareB = library.getRemote(id)?.shareId ?? "";
    expect(shareB).not.toBe(shareA);
    db.query("UPDATE shares SET status = 'committed' WHERE share_id = ?").run(
      shareA,
    );
    release();
    await committing;
    expect(library.getRemote(id)).toMatchObject({
      shareId: shareB,
      status: "pending",
    });
    expect(library.remoteSecrets(id)?.owner).not.toBeNull();
  });

  test("a reset whose reply is lost ends the old row instead of offering dead links", async () => {
    const shares = service();
    const { id } = library.createDoc();
    await shares.begin(id);
    const shareA = library.getRemote(id)?.shareId ?? "";
    recordShareStored(db, shareA, 10);
    await shares.commit(id);
    const lossy = service({
      fetch: async (url, init) => {
        const answer = await direct(url, init);
        if (url.endsWith("/reset"))
          throw new Error("net::ERR_CONNECTION_RESET");
        return answer;
      },
    });
    expect(await lossy.resetLink(id)).toEqual({ ok: false, code: "offline" });
    expect(getShare(db, shareA)?.status).toBe("ended");
    expect(library.getRemote(id)).toMatchObject({
      shareId: shareA,
      status: "ended",
      statusReason: "link_reset",
    });
    expect(await lossy.links(id)).toEqual({ ok: false, code: "not_found" });
  });

  test("sharing off on the server (a plain 404) reads as shares_off, not a portal", async () => {
    const off = service({
      fetch: async () =>
        new Response("Not Found", {
          status: 404,
          headers: { "content-type": "text/plain" },
        }),
    });
    expect(await off.info()).toEqual({ ok: false, code: "shares_off" });
  });

  test("two begins for one document create one share", async () => {
    const shares = service();
    const { id } = library.createDoc();
    const [a, b] = await Promise.all([shares.begin(id), shares.begin(id)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(db.query("SELECT COUNT(*) AS n FROM shares").get()).toEqual({
      n: 1,
    });
  });
});

describe("managing a share", () => {
  async function live() {
    const shares = service();
    const { id } = library.createDoc();
    await shares.begin(id);
    recordShareStored(db, library.getRemote(id)?.shareId ?? "", 10);
    await shares.commit(id);
    return { shares, id, shareId: library.getRemote(id)?.shareId ?? "" };
  }

  test("Reset link: a new pending share that goes live through the upload; the old link ends", async () => {
    const { shares, id, shareId } = await live();
    const before = await shares.links(id);
    const reset = await shares.resetLink(id);
    if (!reset.ok) throw new Error(reset.code);
    const next = library.getRemote(id);
    expect(next?.shareId).not.toBe(shareId);
    expect(next?.status).toBe("pending");
    expect(reset.value.documentName).toBe(`share:${next?.shareId}`);
    expect(getShare(db, shareId)?.status).toBe("ended");
    // No links, and no second reset or view-only, until it commits.
    expect(await shares.links(id)).toEqual({ ok: false, code: "not_found" });
    expect(await shares.resetLink(id)).toEqual({
      ok: false,
      code: "forbidden",
    });
    expect(await shares.makeViewOnly(id)).toEqual({
      ok: false,
      code: "forbidden",
    });
    recordShareStored(db, next?.shareId ?? "", 10);
    expect((await shares.commit(id)).ok).toBe(true);
    const after = await shares.links(id);
    expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));
  });

  test("a reset whose new share can't be recorded deletes it at once", async () => {
    const { shares, id } = await live();
    const real = library.putRemote.bind(library);
    library.putRemote = () => {
      throw Object.assign(new Error("disk"), { code: "disk_full" });
    };
    try {
      expect(await shares.resetLink(id)).toEqual({
        ok: false,
        code: "server_error",
      });
    } finally {
      library.putRemote = real;
    }
    const all = db.query("SELECT status FROM shares").all() as {
      status: string;
    }[];
    // The old share ended with the reset; the new one was deleted.
    expect(all.every((row) => row.status === "ended")).toBe(true);
  });

  test("a view-only share hands out the view link alone", async () => {
    const { shares, id } = await live();
    await shares.makeViewOnly(id);
    const links = await shares.links(id);
    expect(links.ok && links.value.map((link) => link.role)).toEqual(["view"]);
  });

  test("Make view-only keeps the share and marks it view-only", async () => {
    const { shares, id, shareId } = await live();
    expect(await shares.makeViewOnly(id)).toEqual({ ok: true, value: null });
    expect(getShare(db, shareId)?.view_only).toBe(1);
    expect(library.getRemote(id)?.status).toBe("view_only");
  });

  test("Stop sharing is refused offline and ends the share online", async () => {
    const { id, shareId } = await live();
    const offline = service({
      fetch: async () => {
        throw new Error("net::ERR_INTERNET_DISCONNECTED");
      },
    });
    expect(await offline.stopSharing(id)).toEqual({
      ok: false,
      code: "offline",
    });
    expect(library.getRemote(id)?.status).toBe("live");
    expect(await service().stopSharing(id)).toEqual({ ok: true, value: null });
    expect(getShare(db, shareId)?.ended_reason).toBe("sharing_stopped");
    expect(library.getRemote(id)).toBeNull();
  });

  test("owner calls need the owner secret; Stop syncing here is local", async () => {
    const { shares, id } = await live();
    library.setRemoteSecret(id, "owner", null);
    expect(await shares.resetLink(id)).toEqual({
      ok: false,
      code: "forbidden",
    });
    expect(await shares.stopSharing(id)).toEqual({
      ok: false,
      code: "forbidden",
    });
    expect(await shares.stopSyncingHere(id)).toEqual({ ok: true, value: null });
    expect(library.getRemote(id)).toBeNull();
  });
});
