/**
 * W10: the web library's in-page share host answers desktop's `share.*`
 * calls over `IdbSecretStore` and the shared share client, against the
 * real share HTTP API in-process. Consent comes first; the web never
 * uploads images; a pending share is stopped only by the tab holding its
 * document; the stop-sharing key (Q2 = a) round-trips.
 */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import * as Y from "yjs";

import type { BlobStore } from "@/lib/platform/blob-store";
import type { DocHandle, DocSession } from "@/lib/platform/doc-session";
import {
  IdbSecretStore,
  idbShareLibrary,
} from "@/lib/platform/web/library/idb-secret-store";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { createLibraryDoc } from "@/lib/platform/web/library/library-docs";
import { STORES } from "@/lib/platform/web/library/library-schema";
import type { WebDocSession } from "@/lib/platform/web/library/web-doc-session";
import { docLockName } from "@/lib/platform/web/library/web-lease";
import {
  type AskConsent,
  createWebShareHost,
  type ShareBroadcast,
  type WebConsentDetails,
  type WebShareHost,
} from "@/lib/platform/web/library/web-share-host";
import { createShareClient, PLAIN_SEALER } from "@/lib/sharing/share-client";
import { getShare, recordShareStored } from "@/lib/sharing/share-store";
import { parseStopKey, STOP_KEY_PREFIX } from "@/lib/sharing/stop-key";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import {
  browserFetch,
  SHARE_INFO,
  SHARE_SERVER,
} from "@/tests/helpers/library-share-server";
import { createShareDb } from "@/tests/helpers/share-db";
import { FakeLocks } from "@/tests/helpers/web-lease-fakes";

let library: LibraryDb;
let secrets: IdbSecretStore;
let db: Database;

beforeEach(async () => {
  library = await createFakeBrowser().open();
  secrets = new IdbSecretStore(library);
  db = createShareDb();
});
afterEach(() => {
  library.close();
  db.close();
});

/** A session whose documents are plain Y.Docs, ready at once. */
function fakeSession(): WebDocSession {
  const docs = new Map<string, Y.Doc>();
  const session: Pick<DocSession, "open"> = {
    open(docId) {
      const doc = docs.get(docId) ?? new Y.Doc();
      docs.set(docId, doc);
      doc.getXmlFragment("default").insert(0, [new Y.XmlText("hello")]);
      return {
        doc,
        getState: () => ({ ready: true }),
        subscribe: () => () => undefined,
        release: () => undefined,
      } as unknown as DocHandle;
    },
  };
  return session as WebDocSession;
}

const noBlobs = {} as BlobStore;

function makeHost(
  options: {
    locks?: FakeLocks | null;
    maxDocBytes?: number;
    on?: { library: LibraryDb; secrets: IdbSecretStore };
    broadcast?: ShareBroadcast;
  } = {},
) {
  const lib = options.on?.library ?? library;
  const store = options.on?.secrets ?? secrets;
  const info = { ...SHARE_INFO, maxDocBytes: options.maxDocBytes ?? 2_097_152 };
  const client = createShareClient({
    fetch: browserFetch(db, undefined, [], info),
    library: idbShareLibrary(store, lib, {
      createDoc: async () => (await createLibraryDoc(lib)).id,
      discardDoc: async (id) => {
        await lib.run([STORES.docs], "readwrite", "strict", (tx) => {
          tx.objectStore(STORES.docs).delete(id);
        });
      },
    }),
    sealer: PLAIN_SEALER,
    server: SHARE_SERVER,
    linkHost: "tiny.docs.plus",
    schema: 3,
    sleep: async () => undefined,
    commitPolls: 2,
  });
  return createWebShareHost({
    db: lib,
    secrets: store,
    client,
    session: fakeSession(),
    blobs: noBlobs,
    forkCopy: async () => "fork",
    locks: options.locks === undefined ? new FakeLocks() : options.locks,
    broadcast: options.broadcast ?? null,
  });
}

/** BroadcastChannel between tabs: a post reaches every other tab. */
function broadcastHub() {
  const tabs = new Set<(docId: string) => void>();
  return (): ShareBroadcast => {
    let mine: ((docId: string) => void) | null = null;
    return {
      post(docId) {
        for (const listener of tabs) if (listener !== mine) listener(docId);
      },
      listen(onStopped) {
        mine = onStopped;
        tabs.add(onStopped);
        return () => tabs.delete(onStopped);
      },
    };
  };
}

const newDoc = async () => (await createLibraryDoc(library)).id;

/** Consent that answers `accept` and records what it was shown. */
function consent(accept: boolean, shown: WebConsentDetails[] = []): AskConsent {
  return async (details) => {
    shown.push(details);
    return accept;
  };
}

/** Shares `id` and makes it live, as the flow does after the first sync. */
async function shareLive(host: WebShareHost, id: string): Promise<string> {
  host.setConsent(consent(true));
  const started = await host.invoke("share.start", { docId: id });
  if (!started.ok || !started.value.started) throw new Error("not started");
  const shareId = (await secrets.getRemote(id))?.shareId ?? "";
  recordShareStored(db, shareId, 10);
  const committed = await host.invoke("share.commit", { docId: id });
  if (!committed.ok) throw new Error(committed.error.code);
  return shareId;
}

describe("web share host (W10)", () => {
  test("Share waits for consent: no dialog, or Cancel, shares nothing", async () => {
    const host = makeHost();
    const id = await newDoc();
    expect(await host.invoke("share.start", { docId: id })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    const shown: WebConsentDetails[] = [];
    host.setConsent(consent(false, shown));
    expect(
      await host.invoke("share.start", {
        docId: id,
        hexes: ["a".repeat(64), "b".repeat(64)],
      }),
    ).toEqual({ ok: true, value: { started: false, connection: null } });
    expect(shown[0]).toMatchObject({
      protection: "plain_text",
      localImages: 2,
      imageBytes: 0,
      maxDocBytes: 2_097_152,
    });
    expect(shown[0].docBytes).toBeGreaterThan(0);
    expect(await secrets.getRemote(id)).toBeNull();
    expect(db.query("SELECT COUNT(*) AS n FROM shares").get()).toEqual({
      n: 0,
    });
  });

  test("Share: consent, a pending share, then live on commit", async () => {
    const host = makeHost();
    const id = await newDoc();
    host.setConsent(consent(true));
    const started = await host.invoke("share.start", { docId: id });
    if (!started.ok) throw new Error(started.error.code);
    expect(started.value.started).toBe(true);
    expect(started.value.connection).toMatchObject({
      server: SHARE_SERVER,
      role: "edit",
    });
    expect(await host.invoke("share.state", { docId: id })).toMatchObject({
      ok: true,
      value: { status: "pending", owner: true },
    });
    const shareId = (await secrets.getRemote(id))?.shareId ?? "";
    recordShareStored(db, shareId, 10);
    expect(await host.invoke("share.commit", { docId: id })).toEqual({
      ok: true,
      value: { shareId },
    });
    expect(await host.invoke("share.state", { docId: id })).toEqual({
      ok: true,
      value: {
        shareId,
        role: "edit",
        owner: true,
        status: "live",
        statusReason: null,
      },
    });
    const links = await host.invoke("share.links", { docId: id });
    expect(links.ok && links.value.map((link) => link.role)).toEqual([
      "edit",
      "view",
    ]);
  });

  test("a document over the server's cap is refused before anything is made", async () => {
    const host = makeHost({ maxDocBytes: 1 });
    const id = await newDoc();
    host.setConsent(consent(true));
    expect(await host.invoke("share.start", { docId: id })).toMatchObject({
      ok: false,
      error: { code: "document_too_large" },
    });
    expect(await secrets.getRemote(id)).toBeNull();
  });

  test("the web uploads no images: syncAssets reports nothing sent", async () => {
    const host = makeHost();
    expect(
      await host.invoke("share.syncAssets", {
        docId: await newDoc(),
        hexes: ["a".repeat(64)],
        recheck: true,
      }),
    ).toEqual({
      ok: true,
      value: { total: 0, uploaded: 0, missingLocal: 0, refused: null },
    });
  });

  test("setStatus writes the share's own row, never a pending one", async () => {
    const host = makeHost();
    const id = await newDoc();
    host.setConsent(consent(true));
    await host.invoke("share.start", { docId: id });
    expect(
      await host.invoke("share.setStatus", {
        docId: id,
        status: "ended",
        statusReason: "stopped",
      }),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
    const shareId = (await secrets.getRemote(id))?.shareId ?? "";
    recordShareStored(db, shareId, 10);
    await host.invoke("share.commit", { docId: id });
    expect(
      await host.invoke("share.setStatus", {
        docId: id,
        status: "paused",
        statusReason: "too_large",
      }),
    ).toEqual({ ok: true, value: null });
    expect(await secrets.getRemote(id)).toMatchObject({
      status: "paused",
      statusReason: "too_large",
    });
  });

  test("the stop-sharing key stops the link, and tells the tab holding it", async () => {
    const host = makeHost();
    const id = await newDoc();
    const shareId = await shareLive(host, id);
    const key = await host.stopKey(id);
    expect(key?.startsWith(STOP_KEY_PREFIX)).toBe(true);
    expect(parseStopKey(key)?.shareId).toBe(shareId);

    const stopped: unknown[] = [];
    const off = host.on("share.stopped", (payload) => {
      stopped.push(payload);
    });
    expect(await host.stopWithKey("tinydocy-stop.1.nonsense")).toEqual({
      ok: false,
      error: "not_a_key",
    });
    expect(await host.stopWithKey(`  ${key}\n`)).toEqual({
      ok: true,
      value: "stopped",
    });
    expect(getShare(db, shareId)?.status).toBe("ended");
    expect(stopped).toEqual([{ docId: id }]);
    // Over here too, as Stop sharing leaves it: Local again.
    expect(await secrets.getRemote(id)).toBeNull();
    expect(await host.stopWithKey(key ?? "")).toEqual({
      ok: true,
      value: "already_ended",
    });
    off();
  });

  test("no key for a joined share or a pending one", async () => {
    const host = makeHost();
    const id = await newDoc();
    host.setConsent(consent(true));
    await host.invoke("share.start", { docId: id });
    expect(await host.stopKey(id)).toBeNull();
    expect(await host.stopKey(await newDoc())).toBeNull();
  });

  test("Reset link makes a saved key stale (§8.3: offer the new one)", async () => {
    const host = makeHost();
    const id = await newDoc();
    await shareLive(host, id);
    await host.setStopKeyState(id, "saved");
    expect(await host.stopKeyState(id)).toBe("saved");

    const reset = await host.invoke("share.reset", { docId: id });
    if (!reset.ok) throw new Error(reset.error.code);
    const newId = (await secrets.getRemote(id))?.shareId ?? "";
    recordShareStored(db, newId, 10);
    expect((await host.invoke("share.commit", { docId: id })).ok).toBe(true);
    expect(await host.stopKeyState(id)).toBe("stale");

    // A reset without a saved key offers nothing.
    const other = await newDoc();
    await shareLive(host, other);
    await host.invoke("share.reset", { docId: other });
    recordShareStored(db, (await secrets.getRemote(other))?.shareId ?? "", 10);
    await host.invoke("share.commit", { docId: other });
    expect(await host.stopKeyState(other)).toBeNull();
  });

  test("a pending share left by a closed tab is stopped by the tab that holds its lock", async () => {
    const locks = new FakeLocks();
    const host = makeHost({ locks });
    const free = await newDoc();
    const held = await newDoc();
    host.setConsent(consent(true));
    await host.invoke("share.start", { docId: free });
    await host.invoke("share.start", { docId: held });
    // Another tab is still uploading `held`.
    let release = () => {};
    const holding = locks.request(
      docLockName(held),
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    await Promise.resolve();
    expect(await host.recoverPending()).toBe(1);
    expect(await secrets.getRemote(free)).toBeNull();
    expect((await secrets.getRemote(held))?.status).toBe("pending");
    release();
    await holding;
    // Without Web Locks nothing is touched.
    expect(await makeHost({ locks: null }).recoverPending()).toBe(0);
    expect((await secrets.getRemote(held))?.status).toBe("pending");
  });

  test("the writer tab shares a document whose pending share a closed tab left", async () => {
    // Tab A began a share and closed before its commit; tab B became the
    // document's writer, so recoverPending (which needs the lock) skips it.
    const tabA = makeHost();
    const id = await newDoc();
    tabA.setConsent(consent(true));
    await tabA.invoke("share.start", { docId: id });
    const left = (await secrets.getRemote(id))?.shareId ?? "";
    expect((await secrets.getRemote(id))?.status).toBe("pending");

    const tabB = makeHost();
    tabB.setConsent(consent(true));
    const started = await tabB.invoke("share.start", { docId: id });
    expect(started.ok && started.value.started).toBe(true);
    const row = await secrets.getRemote(id);
    expect(row?.status).toBe("pending");
    expect(row?.shareId).not.toBe(left);
    // The left share is stopped on the server too.
    expect(getShare(db, left)?.status ?? "deleted").not.toBe("pending");
    // A tab never cancels its own upload: a second Share is refused.
    expect(await tabB.invoke("share.start", { docId: id })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect((await secrets.getRemote(id))?.shareId).toBe(row?.shareId ?? "");
  });

  test("Stop a link with a key in one tab takes the writer tab to Local", async () => {
    const hub = broadcastHub();
    const writer = makeHost({ broadcast: hub() });
    const other = makeHost({ broadcast: hub() });
    const id = await newDoc();
    await shareLive(writer, id);
    const key = (await writer.stopKey(id)) ?? "";
    const heard: unknown[] = [];
    writer.on("share.stopped", (payload) => {
      heard.push(payload);
    });
    const told: unknown[] = [];
    other.on("share.stopped", (payload) => {
      told.push(payload);
    });
    expect(await other.stopWithKey(key)).toEqual({
      ok: true,
      value: "stopped",
    });
    expect(heard).toEqual([{ docId: id }]);
    expect(told).toEqual([{ docId: id }]);
  });

  test("a joined document with no content yet waits for its first sync", async () => {
    const host = makeHost();
    const owner = await newDoc();
    const shareId = await shareLive(host, owner);
    const links = await host.invoke("share.links", { docId: owner });
    if (!links.ok) throw new Error(links.error.code);
    const edit = links.value.find((link) => link.role === "edit")?.url ?? "";
    const secret = new URLSearchParams(new URL(edit).hash.slice(1)).get("e");

    const joined = await host.join({
      shareId,
      role: "edit",
      secret: secret ?? "",
    });
    if (!joined.ok) throw new Error(joined.error.code);
    expect(joined.value.existing).toBe(true);
    // This library owns that share: joining it again opens the same copy.
    expect(joined.value.docId).toBe(owner);
    expect(await host.awaitsFirstSync(owner)).toBe(false);

    // Another browser joins: an empty copy that waits for the share.
    const other = await createFakeBrowser().open();
    try {
      const otherSecrets = new IdbSecretStore(other);
      const guest = makeHost({
        on: { library: other, secrets: otherSecrets },
      });
      const added = await guest.join({
        shareId,
        role: "edit",
        secret: secret ?? "",
      });
      if (!added.ok) throw new Error(added.error.code);
      expect(added.value.existing).toBe(false);
      const docId = added.value.docId;
      expect(await guest.awaitsFirstSync(docId)).toBe(true);
      expect(await guest.invoke("share.state", { docId })).toMatchObject({
        ok: true,
        value: { status: "joining", owner: false, role: "edit" },
      });
      // A joiner holds no owner secret: no stop-sharing key.
      expect(await guest.stopKey(docId)).toBeNull();
      expect(await otherSecrets.get(docId, "owner")).toBeNull();
    } finally {
      other.close();
    }
  });
});
