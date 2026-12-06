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
  REMINDER_CHANGED_EVENT,
  readReminderMeta,
} from "@/lib/platform/web/library/backup-reminders";
import {
  IdbSecretStore,
  idbShareLibrary,
} from "@/lib/platform/web/library/idb-secret-store";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { createLibraryDoc } from "@/lib/platform/web/library/library-docs";
import { STORES } from "@/lib/platform/web/library/library-schema";
import { readStopped } from "@/lib/platform/web/library/library-sharing";
import type { WebDocSession } from "@/lib/platform/web/library/web-doc-session";
import { shareUploadLockName } from "@/lib/platform/web/library/web-lease";
import {
  type AskConsent,
  createWebShareHost,
  type ShareBroadcast,
  type StoppedShare,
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
    shares?: "on" | "off";
    on?: { library: LibraryDb; secrets: IdbSecretStore };
    broadcast?: ShareBroadcast;
    restoreDoc?: (docId: string, title: string) => Promise<void>;
  } = {},
) {
  const lib = options.on?.library ?? library;
  const store = options.on?.secrets ?? secrets;
  const info = {
    ...SHARE_INFO,
    maxDocBytes: options.maxDocBytes ?? 2_097_152,
    features: { shares: options.shares ?? "on" },
  };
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
    restoreDoc: options.restoreDoc ?? (async () => undefined),
    locks: options.locks === undefined ? new FakeLocks() : options.locks,
    broadcast: options.broadcast ?? null,
  });
}

/** BroadcastChannel between tabs: a post reaches every other tab. */
function broadcastHub() {
  const tabs = new Set<(stopped: StoppedShare) => void>();
  return (): ShareBroadcast => {
    let mine: ((stopped: StoppedShare) => void) | null = null;
    return {
      post(stopped) {
        for (const listener of tabs) if (listener !== mine) listener(stopped);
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

/** Waits up to 4 s for a cross-tab message to arrive (loaded CI runners). */
const until = async (check: () => boolean) => {
  for (let i = 0; i < 400 && !check(); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
};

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

  test("share.info asks no server; a Share that finds sharing off says so", async () => {
    const host = makeHost({ shares: "off" });
    const id = await newDoc();
    // Before any Share: taken as on, with no request.
    expect(await host.invoke("share.info", {})).toEqual({
      ok: true,
      value: { enabled: true, shares: true, protection: "plain_text" },
    });
    host.setConsent(consent(true));
    expect(await host.invoke("share.start", { docId: id })).toMatchObject({
      ok: false,
      error: { code: "shares_off" },
    });
    expect(await host.invoke("share.info", {})).toMatchObject({
      ok: true,
      value: { shares: false },
    });
  });

  test("the first share makes the backup reminder due, once", async () => {
    let fired = 0;
    const onChanged = () => {
      fired += 1;
    };
    window.addEventListener(REMINDER_CHANGED_EVENT, onChanged);
    try {
      const host = makeHost();
      expect((await readReminderMeta(library)).firstSharedAt).toBeNull();
      const id = await newDoc();
      await shareLive(host, id);
      const first = (await readReminderMeta(library)).firstSharedAt;
      expect(first).not.toBeNull();
      expect(fired).toBe(1);
      // A reset and a second share leave it as it was.
      await host.invoke("share.reset", { docId: id });
      recordShareStored(db, (await secrets.getRemote(id))?.shareId ?? "", 10);
      await host.invoke("share.commit", { docId: id });
      await shareLive(host, await newDoc());
      expect((await readReminderMeta(library)).firstSharedAt).toBe(first);
      expect(fired).toBe(1);
    } finally {
      window.removeEventListener(REMINDER_CHANGED_EVENT, onChanged);
    }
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

  test("a pending share left by a closed tab is stopped at start-up unless a tab uploads it", async () => {
    const locks = new FakeLocks();
    // A tab that began two shares, then closed (its locks went with it).
    const closed = makeHost();
    const free = await newDoc();
    const held = await newDoc();
    closed.setConsent(consent(true));
    await closed.invoke("share.start", { docId: free });
    await closed.invoke("share.start", { docId: held });
    const host = makeHost({ locks });
    // Another tab is still uploading `held`.
    let release = () => {};
    const holding = locks.request(
      shareUploadLockName(held),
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

  test("a late Cancel from the old writer never ends the new writer's share", async () => {
    // Tab A is uploading S1 when tab B takes the document (Edit here
    // anyway moves the writer lock, not the upload lock).
    const locks = new FakeLocks();
    const tabA = makeHost({ locks });
    const tabB = makeHost({ locks });
    const id = await newDoc();
    tabA.setConsent(consent(true));
    tabB.setConsent(consent(true));
    await tabA.invoke("share.start", { docId: id });
    const s1 = (await secrets.getRemote(id))?.shareId ?? "";
    expect(locks.isHeld(shareUploadLockName(id))).toBe(true);

    // B can't stop A's upload while it runs.
    expect(await tabB.invoke("share.start", { docId: id })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect((await secrets.getRemote(id))?.shareId).toBe(s1);

    // A's upload fails: it cancels its own share and lets go.
    expect(await tabA.invoke("share.cancel", { docId: id })).toEqual({
      ok: true,
      value: null,
    });
    expect(locks.isHeld(shareUploadLockName(id))).toBe(false);

    // B shares S2. A's flow calling Cancel or Commit late touches nothing.
    const started = await tabB.invoke("share.start", { docId: id });
    expect(started.ok && started.value.started).toBe(true);
    const s2 = (await secrets.getRemote(id))?.shareId ?? "";
    expect(s2).not.toBe(s1);
    for (const late of ["share.cancel", "share.commit"] as const)
      expect(await tabA.invoke(late, { docId: id })).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
    expect(await secrets.getRemote(id)).toMatchObject({
      shareId: s2,
      status: "pending",
    });
    expect(getShare(db, s2)?.status).toBe("pending");
    recordShareStored(db, s2, 10);
    expect(await tabB.invoke("share.commit", { docId: id })).toEqual({
      ok: true,
      value: { shareId: s2 },
    });
    expect(locks.isHeld(shareUploadLockName(id))).toBe(false);
  });

  test("a tab commits or cancels only the share it began", async () => {
    // Without Web Locks too: the row's share id decides.
    const tabA = makeHost({ locks: null });
    const tabB = makeHost({ locks: null });
    const id = await newDoc();
    expect(await tabB.invoke("share.cancel", { docId: id })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    tabA.setConsent(consent(true));
    await tabA.invoke("share.start", { docId: id });
    for (const call of ["share.cancel", "share.commit"] as const)
      expect(await tabB.invoke(call, { docId: id })).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
    expect((await secrets.getRemote(id))?.status).toBe("pending");
  });

  test("a stop heard from another tab counts only once the share is gone here", async () => {
    const hub = broadcastHub();
    const liar = hub();
    const writer = makeHost({ broadcast: hub() });
    const id = await newDoc();
    const shareId = await shareLive(writer, id);
    const heard: unknown[] = [];
    writer.on("share.stopped", (payload) => {
      heard.push(payload);
    });
    // A stray message about a share this library still holds: nothing.
    // A read queued after the post resolves only after the listener's own
    // read, so the checks below see its answer however slow the runner.
    liar.post({ docId: id, shareId });
    const row = await secrets.getRemote(id);
    expect(heard).toEqual([]);
    expect(row?.status).toBe("live");

    // Once the row is gone, the same message takes the tab to Local.
    await secrets.deleteRemote({ docId: id, shareId });
    liar.post({ docId: id, shareId });
    await until(() => heard.length > 0);
    expect(heard).toEqual([{ docId: id }]);

    // A closed library listens no more.
    writer.dispose();
    liar.post({ docId: id, shareId });
    await secrets.getRemote(id);
    expect(heard).toHaveLength(1);
  });

  test("only a well-formed stop message is read", () => {
    const docId = "d";
    const shareId = "s";
    expect(readStopped({ kind: "stopped", docId, shareId })).toEqual({
      docId,
      shareId,
    });
    for (const bad of [
      null,
      "stopped",
      { kind: "stopped", docId },
      { kind: "other", docId, shareId },
      { kind: "stopped", docId: 1, shareId },
    ])
      expect(readStopped(bad)).toBeNull();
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
    // The writer checks its own row first.
    await until(() => heard.length > 0);
    expect(heard).toEqual([{ docId: id }]);
    expect(told).toEqual([{ docId: id }]);
  });

  /** A live share from this library and its edit link's join target. */
  async function editLinkOf(host: WebShareHost) {
    const owner = await newDoc();
    const shareId = await shareLive(host, owner);
    const links = await host.invoke("share.links", { docId: owner });
    if (!links.ok) throw new Error(links.error.code);
    const edit = links.value.find((link) => link.role === "edit")?.url ?? "";
    const secret = new URLSearchParams(new URL(edit).hash.slice(1)).get("e");
    return { shareId, role: "edit" as const, secret: secret ?? "" };
  }

  test("joining a held share whose document is in Trash restores it", async () => {
    const link = await editLinkOf(makeHost());
    const other = await createFakeBrowser().open();
    try {
      const restored: string[] = [];
      const guest = makeHost({
        on: { library: other, secrets: new IdbSecretStore(other) },
        restoreDoc: async (docId) => {
          restored.push(docId);
        },
      });
      const added = await guest.join(link);
      if (!added.ok) throw new Error(added.error.code);
      const docId = added.value.docId;
      await other.run([STORES.docs], "readwrite", "strict", (tx) => {
        const docs = tx.objectStore(STORES.docs);
        const request = docs.get(docId);
        request.onsuccess = () =>
          docs.put({ ...request.result, trashed_at: Date.now() });
      });
      expect(await guest.join(link)).toEqual({
        ok: true,
        value: { docId, existing: true },
      });
      expect(restored).toEqual([docId]);
    } finally {
      other.close();
    }
  });

  test("two tabs joining one link at once open the same document", async () => {
    const link = await editLinkOf(makeHost());
    const other = await createFakeBrowser().open();
    try {
      const otherSecrets = new IdbSecretStore(other);
      const tab = () =>
        makeHost({ on: { library: other, secrets: otherSecrets } });
      const [first, second] = await Promise.all([
        tab().join(link),
        tab().join(link),
      ]);
      if (!first.ok || !second.ok)
        throw new Error(`${JSON.stringify(first)} ${JSON.stringify(second)}`);
      expect(second.value.docId).toBe(first.value.docId);
      expect(
        (await otherSecrets.listRemotes()).map((row) => row.docId),
      ).toEqual([first.value.docId]);
    } finally {
      other.close();
    }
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
