/**
 * The web library's `DocSession` (web library §4, §7.2, W3): one writer tab
 * per document, every other tab a live, read-only mirror.
 *
 * - **Writer** (holds the Web Lock `tinydocy-lib/doc/<id>`): loads from the
 *   `DocStore`, appends through the shared `Batcher`, compacts, and posts
 *   every update its document receives on the document's channel.
 * - **Mirror** (any other tab): loads from storage, asks the writer for the
 *   rest (`hello` → `diff`), applies the writer's updates live and never
 *   appends. `readOnlyReason` is `open_elsewhere`, so `WriteGate` keeps the
 *   plugins that write on open from making a change.
 * - **Edit here** asks the writer to hand over; after 3 s without an answer
 *   **Edit here anyway** steals the lock. A tab whose lock was stolen still
 *   appends what it had queued and posts its whole state as `final`, which
 *   the new writer appends (§4.2). Nothing is dropped.
 * - **Automatic promotion**: a visible mirror queues for the lock (and
 *   aborts when hidden). When the writer closes or crashes, the first one
 *   in the queue becomes the writer and appends what it received live but
 *   storage lacks: the writer's last second is rescued.
 * - **bfcache**: a writer flushes and releases in `pagehide` (a held lock
 *   keeps a page out of bfcache); `pageshow` from bfcache takes the lock
 *   again if it is free, or mirrors.
 * - **No Web Locks**: every tab is a writer and storage stays correct
 *   (W-D3); the first document a tab opens says so once.
 * - **Unload journal** (#479): an append in flight when the page unloads
 *   is lost (the browser aborts it), so `pagehide` writes each writer's
 *   unsaved updates (closing documents' too) to `unload-journal`; the next
 *   writer of the document applies them and appends what storage lacks,
 *   as a promoted mirror's rescue. `recoverJournaled` opens every
 *   journaled document at start, so one nobody reopens is stored too.
 *
 * Storage correctness never depends on any of this: `IdbDocStore`'s
 * compaction is safe with any number of writers (W-D3, §2.5).
 */
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import {
  Batcher,
  type BatcherHealth,
  type Clock,
  type DocSummary,
  systemClock,
} from "@/lib/platform/batcher";
import {
  ASSET_MIGRATION_ORIGIN,
  type DocHandle,
  type DocHandleState,
  type DocSession,
  HYDRATE_ORIGIN,
  MIGRATION_ORIGIN,
  STORAGE_ORIGIN,
} from "@/lib/platform/doc-session";
import {
  type DocStore,
  DocStoreError,
  isDocStoreError,
  type LoadedDoc,
  type UpdateOrigin,
} from "@/lib/platform/doc-store";
import {
  isRemoteOrigin,
  type LocalSessionOptions,
  RELEASE_DELAY_MS,
  runStoredStep,
} from "@/lib/platform/local-session";
import {
  browserLocks,
  type HeldLock,
  type LocksLike,
  tryLock,
} from "@/lib/web-locks";

import {
  browserChannels,
  type ChannelFactory,
  type ChannelLike,
  type DocChannelMessage,
  docChannelName,
  parseDocChannelMessage,
} from "./doc-channel";
import { UNLOAD_JOURNAL_MAX_BYTES, type UnloadJournal } from "./unload-journal";
import { docLockName, queueLock, stealLock } from "./web-lease";

/** Edit here waits this long for the writer before offering a steal (§4.2). */
export const HANDOFF_TIMEOUT_MS = 3000;
/** Export waits this long for an open document's writer to save (§4.2). */
export const FLUSH_REQUEST_TIMEOUT_MS = 1000;

/**
 * Updates that came from another tab over the channel. A mirror never
 * appends them (it has no batcher); a writer appends them as `local` only if
 * they add something (a stolen tab's `final`): Yjs emits no update for
 * content it already has.
 */
export const TAB_ORIGIN: unique symbol = Symbol("tinydocy-tab");

/** Who edits this document in this tab. */
export type LeaseRole =
  /** Deciding: the first lock attempt or load hasn't finished. */
  | "pending"
  /** This tab holds the lock and saves the document. */
  | "writer"
  /** Another tab edits; this one follows live, read-only. */
  | "mirror"
  /** No Web Locks in this browser: every tab writes (§4.3). */
  | "solo";

/** What the banner says (§9). Null: nothing to say. */
export type LeaseNotice =
  /** Mirror: "This document is open for editing in another tab." */
  | "open_elsewhere"
  /** Edit here asked; waiting up to 3 s for the writer. */
  | "asking"
  /** The writer didn't answer: offer **Edit here anyway**. */
  | "unanswered"
  /** Edit here succeeded: "Editing here." (announced, then cleared). */
  | "editing_here"
  /** The writer closed and this tab took over: "You can edit here now." */
  | "promoted"
  /** Another tab stole the lock: "Editing moved to another tab." */
  | "moved"
  /** No Web Locks (once per tab). */
  | "no_locks";

export type LeaseState = { role: LeaseRole; notice: LeaseNotice | null };

/** The lease of one open document, for the banner and its buttons. */
export interface DocLeaseControl {
  getState(): LeaseState;
  subscribe(listener: () => void): () => void;
  /** **Edit here**: asks the writer to hand over (mirror only). */
  editHere(): void;
  /** **Edit here anyway**: steals after the timeout (mirror only). */
  editHereAnyway(): void;
  /** **Cancel** on the unanswered banner: back to the plain mirror banner. */
  cancel(): void;
  /** Hides a one-time notice (`promoted`, `no_locks`, `editing_here`). */
  dismiss(): void;
}

/** Window lifecycle the session follows; tests pass a fake. */
export type PageLifecycle = {
  isVisible(): boolean;
  /** Calls `listener` on every `visibilitychange`. Returns the unsubscribe. */
  onVisibility(listener: (visible: boolean) => void): () => void;
  onPageHide(listener: () => void): () => void;
  onPageShow(listener: (persisted: boolean) => void): () => void;
};

/** The page's lifecycle from `document` and `window`. */
export function browserLifecycle(): PageLifecycle {
  const on = <K extends keyof WindowEventMap>(
    type: K,
    fn: (event: WindowEventMap[K]) => void,
  ) => {
    window.addEventListener(type, fn);
    return () => window.removeEventListener(type, fn);
  };
  return {
    isVisible: () => document.visibilityState === "visible",
    onVisibility(listener) {
      const fn = () => listener(document.visibilityState === "visible");
      document.addEventListener("visibilitychange", fn);
      return () => document.removeEventListener("visibilitychange", fn);
    },
    onPageHide: (listener) => on("pagehide", () => listener()),
    onPageShow: (listener) =>
      on("pageshow", (event) => listener(event.persisted)),
  };
}

/** Test seams (the `library` Playwright harness and unit tests). */
export type WebDocSessionTestHooks = {
  /** A frozen or unresponsive writer: handoff requests go unanswered. */
  ignoreHandoff?: boolean;
};

export type WebDocSessionOptions = {
  store: DocStore;
  /** Default `navigator.locks`; null runs without Web Locks (§4.3). */
  locks?: LocksLike | null;
  /** Default `BroadcastChannel`. */
  channels?: ChannelFactory;
  lifecycle?: PageLifecycle;
  /** This tab's id on the channels. Default a new UUID. */
  tabId?: string;
  clock?: Clock;
  describe?: (doc: Y.Doc) => DocSummary;
  onHealth?: (docId: string, health: BatcherHealth) => void;
  scheduleIdle?: (fn: () => void) => void;
  /**
   * Sees each state known to be stored while this tab writes the document,
   * as `local-session`'s hook does: the hydrated document when it becomes
   * the writer, and the state each compaction encodes. It reads what it
   * needs at once and may return a step to run once that state is stored
   * (the image store recounts references, image store spec §3.4). Mirrors
   * never call it: the writer owns the document's references.
   */
  onStoredState?: LocalSessionOptions["onStoredState"];
  /** Renames the open document (a `rename` from another tab's sidebar). */
  setTitle?: (doc: Y.Doc, title: string) => void;
  /**
   * Keeps unsaved updates across an unload (#479): written in `pagehide`,
   * taken back when this tab next writes the document. None: an unload
   * loses the append in flight.
   */
  journal?: UnloadJournal;
  /**
   * (Live, W10) Whether a document is a join that hasn't received content:
   * its writer opens it ready but not authoritative until `markSynced`, so
   * the editor never seeds a title into a share that already has one.
   */
  awaitsFirstSync?: (docId: string) => Promise<boolean>;
  handoffTimeoutMs?: number;
  testHooks?: WebDocSessionTestHooks;
};

export interface WebDocSession extends DocSession {
  /** The lease of an open document, or null when it isn't open here. */
  lease(docId: string): DocLeaseControl | null;
  /**
   * Asks the writer of `docId` in another tab to save (export, §4.2).
   * Resolves true once it answered, false after the timeout or when no
   * tab edits it; storage is then at most about 1 s behind.
   */
  requestFlush(docId: string, timeoutMs?: number): Promise<boolean>;
  /**
   * Compacts `docId` now when this tab writes it (normally it waits for
   * 500 rows or 1 MiB, on idle): the soak and tests exercise compaction
   * with it. Resolves once done; a no-op elsewhere.
   */
  compactNow(docId: string): Promise<void>;
  /**
   * Renames a document through its title heading (details spec §2.3, G4):
   * here when this tab writes it, through the writer when another tab
   * does, or by opening it here (released at once; the session saves and
   * closes it a second later). Needs `setTitle`.
   */
  rename(docId: string, title: string): Promise<void>;
  /**
   * Edits not yet saved: a batch queued, in flight or failed, or a released
   * document still closing. Arms the `beforeunload` guard (§2.3).
   */
  hasUnsaved(): boolean;
  /**
   * Stores what the unload journal holds (#479): opens each journaled
   * document `known` names, as a rename of a closed document does (the
   * writer appends the entry), and drops the entries of documents it
   * doesn't name (purged, or never in this library). Resolves when done.
   */
  recoverJournaled(known: (docId: string) => boolean): Promise<void>;
  /** Releases every lock and channel and stops listening (root unmount). */
  dispose(): Promise<void>;
}

const INITIAL_STATE: DocHandleState = {
  ready: false,
  authoritative: false,
  readOnlyReason: null,
  error: null,
};

type Entry = {
  docId: string;
  doc: Y.Doc;
  awareness: Awareness;
  state: DocHandleState;
  listeners: Set<() => void>;
  lease: LeaseState;
  leaseListeners: Set<() => void>;
  refs: number;
  releaseTimer: unknown;
  channel: ChannelLike;
  /** The writer's lock, while this tab holds it. */
  held: HeldLock | null;
  /** The mirror's queued lock request, while visible. */
  queued: AbortController | null;
  batcher: Batcher | null;
  compacting: Promise<void> | null;
  /** `store.load` succeeded for the writer role: `close` gives it back. */
  storeHeld: boolean;
  /** The content was loaded once: a mirror needn't load again. */
  loaded: boolean;
  /** Bumped on every role change, so stale async steps stop. */
  generation: number;
  handoffTimer: unknown;
  closed: boolean;
  /** (Live) The share made it view-only (`setReadOnly`). */
  viewOnly: boolean;
  /** (Live) `markSynced` came: a join's first sync arrived. */
  synced: boolean;
};

/** The stored origin of a Yjs transaction origin, or null if never appended. */
function storedOrigin(origin: unknown): UpdateOrigin | null {
  if (origin === HYDRATE_ORIGIN || origin === STORAGE_ORIGIN) return null;
  if (origin === MIGRATION_ORIGIN || origin === ASSET_MIGRATION_ORIGIN)
    return "migration";
  // (Live, W10) a sync provider's own transactions: someone else's edits.
  if (isRemoteOrigin(origin)) return "remote";
  return "local";
}

function applyLoaded(doc: Y.Doc, loaded: LoadedDoc): void {
  Y.transact(
    doc,
    () => {
      if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
      for (const update of loaded.updates) Y.applyUpdate(doc, update);
    },
    HYDRATE_ORIGIN,
  );
}

/**
 * What `doc` has that storage (`loaded`) lacks, or null when nothing: the
 * rescue a promoted mirror appends (§4.2). Checked on a scratch copy of the
 * stored state, because the delete set always travels in a diff.
 */
export function rescueDiff(doc: Y.Doc, loaded: LoadedDoc): Uint8Array | null {
  const stored = new Y.Doc();
  try {
    applyLoaded(stored, loaded);
    const diff = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(stored));
    let changed = false;
    stored.on("update", () => {
      changed = true;
    });
    Y.applyUpdate(stored, diff);
    return changed ? diff : null;
  } finally {
    stored.destroy();
  }
}

/**
 * Applies an unload journal entry as hydrate (never appended as such: the
 * rescue appends what storage lacks). An unreadable entry is ignored.
 */
function applyJournal(doc: Y.Doc, update: Uint8Array): void {
  try {
    Y.applyUpdate(doc, update, HYDRATE_ORIGIN);
  } catch {
    // Corrupt or foreign: storage stays as it is.
  }
}

function defaultScheduleIdle(fn: () => void): void {
  if (typeof requestIdleCallback === "function") requestIdleCallback(fn);
  else setTimeout(fn, 0);
}

const isAbort = (error: unknown) =>
  (error as { name?: unknown } | null)?.name === "AbortError";

export function createWebDocSession(
  options: WebDocSessionOptions,
): WebDocSession {
  const store = options.store;
  const locks = options.locks === undefined ? browserLocks() : options.locks;
  const channels = options.channels ?? browserChannels;
  const lifecycle = options.lifecycle ?? browserLifecycle();
  const tabId = options.tabId ?? crypto.randomUUID();
  const clock = options.clock ?? systemClock;
  const scheduleIdle = options.scheduleIdle ?? defaultScheduleIdle;
  const handoffTimeout = options.handoffTimeoutMs ?? HANDOFF_TIMEOUT_MS;
  const hooks = options.testHooks ?? {};
  const entries = new Map<string, Entry>();
  const closing = new Map<string, Promise<void>>();
  /** Entries `close` took out of `entries`, until their last save ends. */
  const closingEntries = new Set<Entry>();
  let noLocksShown = false;
  let disposed = false;

  function setState(entry: Entry, change: Partial<DocHandleState>): void {
    entry.state = { ...entry.state, ...change };
    for (const listener of entry.listeners) listener();
  }

  function setLease(entry: Entry, change: Partial<LeaseState>): void {
    entry.lease = { ...entry.lease, ...change };
    for (const listener of entry.leaseListeners) listener();
  }

  function post(entry: Entry, message: DocChannelMessage): void {
    if (entry.closed) return;
    try {
      entry.channel.postMessage(message);
    } catch {
      // A closed channel (the page is going away): nothing to tell.
    }
  }

  const isWriter = (entry: Entry) =>
    entry.lease.role === "writer" || entry.lease.role === "solo";

  // ---- edits ---------------------------------------------------------

  function onUpdate(entry: Entry, update: Uint8Array, origin: unknown): void {
    if (!isWriter(entry)) return;
    const stored = storedOrigin(origin);
    if (stored && entry.batcher) entry.batcher.push(stored, update);
    // Mirrors get every update, storage's merges included; not hydrate,
    // which they loaded themselves.
    if (entry.lease.role === "writer" && origin !== HYDRATE_ORIGIN) {
      post(entry, { type: "update", from: tabId, update });
    }
  }

  function onMessage(entry: Entry, data: unknown): void {
    const message = parseDocChannelMessage(data);
    if (!message || message.from === tabId || entry.closed) return;
    const role = entry.lease.role;
    switch (message.type) {
      case "update":
        if (role === "mirror" || role === "pending")
          Y.applyUpdate(entry.doc, message.update, TAB_ORIGIN);
        return;
      case "final":
        // A stolen tab's last state: the writer appends what is new (§4.2).
        if (role !== "solo")
          Y.applyUpdate(entry.doc, message.update, TAB_ORIGIN);
        return;
      case "diff":
        if (message.to === tabId && role !== "solo")
          Y.applyUpdate(entry.doc, message.update, TAB_ORIGIN);
        return;
      case "hello":
        if (role === "writer") {
          post(entry, {
            type: "diff",
            from: tabId,
            to: message.from,
            update: Y.encodeStateAsUpdate(entry.doc, message.sv),
          });
        }
        return;
      case "writer":
        if (role !== "mirror") return;
        // Another tab took over: this tab's Edit here is moot.
        if (
          entry.lease.notice === "asking" ||
          entry.lease.notice === "unanswered"
        ) {
          clearHandoffTimer(entry);
          setLease(entry, { notice: "open_elsewhere" });
        }
        sayHello(entry);
        return;
      case "handoff-request":
        if (role === "writer" && !hooks.ignoreHandoff)
          void handOver(entry, message.from);
        return;
      case "handoff-ready":
        return;
      case "flush-request":
        if (role === "writer") {
          const answer = () =>
            post(entry, { type: "flushed", from: tabId, id: message.id });
          void flushEntry(entry).then(answer, answer);
        }
        return;
      case "flushed":
        return;
      case "rename":
        if (role === "writer" && options.setTitle && entry.state.ready) {
          options.setTitle(entry.doc, message.title);
        }
        return;
    }
  }

  function sayHello(entry: Entry): void {
    post(entry, {
      type: "hello",
      from: tabId,
      sv: Y.encodeStateVector(entry.doc),
    });
  }

  // ---- roles -----------------------------------------------------------

  function fail(entry: Entry, error: unknown): void {
    setState(entry, {
      error: isDocStoreError(error)
        ? error
        : new DocStoreError("library_unavailable", String(error)),
    });
  }

  /**
   * Becomes the writer: loads, applies what storage has, appends what this
   * tab has and storage lacks (a promoted mirror's rescue), then edits.
   */
  async function becomeWriter(
    entry: Entry,
    held: HeldLock | null,
    notice: LeaseNotice | null,
  ): Promise<void> {
    const generation = ++entry.generation;
    entry.held = held;
    abortQueue(entry);
    if (held) {
      void held.stolen.then(() => {
        if (entry.held === held) void onStolen(entry);
      });
    }
    await closing.get(entry.docId);
    let loaded: LoadedDoc;
    try {
      loaded = await store.load(entry.docId);
    } catch (error) {
      if (entry.generation !== generation) return;
      fail(entry, error);
      held?.release();
      entry.held = null;
      return;
    }
    entry.storeHeld = true;
    if (entry.closed || entry.generation !== generation) {
      entry.storeHeld = false;
      // Superseded: a failed close is the next open's to retry.
      await store.close(entry.docId).catch(() => {});
      return;
    }
    // Content this tab had before the load (a mirror's live updates, a
    // stolen tab's `final`) or the last page's unload journal may be
    // missing from storage: append it.
    const hadContent = entry.doc.store.clients.size > 0;
    const journaled = options.journal?.read(entry.docId) ?? null;
    try {
      applyLoaded(entry.doc, loaded);
    } catch (error) {
      fail(entry, new DocStoreError("corrupt", String(error)));
      // Nothing to edit here: let another tab try.
      entry.storeHeld = false;
      await store.close(entry.docId).catch(() => {});
      held?.release();
      if (entry.held === held) entry.held = null;
      return;
    }
    if (journaled) applyJournal(entry.doc, journaled.update);
    const rescue =
      hadContent || journaled ? rescueDiff(entry.doc, loaded) : null;
    entry.loaded = true;
    // The hydrated document is the stored state (the rescue only adds).
    void runStoredStep(options.onStoredState?.(entry.docId, entry.doc));
    entry.batcher = new Batcher({
      store,
      docId: entry.docId,
      loaded,
      clock,
      describe: options.describe && (() => options.describe?.(entry.doc) ?? {}),
      onHealth: (health) => {
        if (health.failing?.code === "document_too_large")
          setState(entry, { readOnlyReason: "document_too_large" });
        options.onHealth?.(entry.docId, health);
      },
      onCompactDue: () => scheduleIdle(() => void compact(entry)),
    });
    if (rescue) entry.batcher.push("local", rescue);
    if (journaled) {
      // Stored once the rescue is acked (at once when storage had it all).
      const clear = () => options.journal?.clear(entry.docId, journaled.raw);
      if (rescue) void entry.batcher.flush().then(clear, () => {});
      else clear();
    }
    let awaiting = false;
    try {
      awaiting = (await options.awaitsFirstSync?.(entry.docId)) === true;
    } catch {
      awaiting = false;
    }
    if (entry.closed || entry.generation !== generation) return;
    clearHandoffTimer(entry);
    setLease(entry, { role: held ? "writer" : "solo", notice });
    setState(entry, {
      ready: true,
      authoritative: !awaiting || entry.synced,
      readOnlyReason: entry.viewOnly ? "view_only" : null,
    });
    if (held) post(entry, { type: "writer", from: tabId });
  }

  /** Becomes a mirror: loads once, catches up from the writer, queues. */
  async function becomeMirror(
    entry: Entry,
    notice: LeaseNotice | null,
  ): Promise<void> {
    const generation = ++entry.generation;
    setLease(entry, { role: "mirror", notice: notice ?? "open_elsewhere" });
    setState(entry, { readOnlyReason: "open_elsewhere" });
    if (!entry.loaded) {
      await closing.get(entry.docId);
      try {
        const loaded = await store.load(entry.docId);
        await store.close(entry.docId);
        if (entry.closed || entry.generation !== generation) return;
        applyLoaded(entry.doc, loaded);
        entry.loaded = true;
      } catch (error) {
        if (entry.generation === generation) fail(entry, error);
        return;
      }
      setState(entry, { ready: true, authoritative: true });
    }
    sayHello(entry);
    queueIfVisible(entry);
  }

  /** Stops writing: saves what is queued and gives the document back. */
  async function detach(entry: Entry): Promise<boolean> {
    const batcher = entry.batcher;
    entry.batcher = null;
    let saved = true;
    if (batcher) {
      saved = await batcher.flush().then(
        () => true,
        () => false,
      );
      await entry.compacting;
      batcher.dispose();
    }
    if (entry.storeHeld) {
      entry.storeHeld = false;
      await store.close(entry.docId).catch(() => {});
    }
    return saved;
  }

  /** The writer's side of **Edit here** (§4.2). */
  async function handOver(entry: Entry, requester: string): Promise<void> {
    const held = entry.held;
    if (!held) return;
    entry.generation++;
    entry.held = null;
    setLease(entry, { role: "mirror", notice: "open_elsewhere" });
    setState(entry, { readOnlyReason: "open_elsewhere" });
    const saved = await detach(entry);
    // Not saved (storage refused): the new writer appends it instead.
    if (!saved) {
      post(entry, {
        type: "final",
        from: tabId,
        update: Y.encodeStateAsUpdate(entry.doc),
      });
    }
    post(entry, { type: "handoff-ready", from: tabId, to: requester });
    held.release();
    if (!entry.closed) await becomeMirror(entry, "open_elsewhere");
  }

  /** Another tab stole the lock (**Edit here anyway**, §4.2). */
  async function onStolen(entry: Entry): Promise<void> {
    entry.held = null;
    entry.generation++;
    setLease(entry, { role: "mirror", notice: "moved" });
    setState(entry, { readOnlyReason: "open_elsewhere" });
    // Posted first: this tab's queued appends may never finish.
    post(entry, {
      type: "final",
      from: tabId,
      update: Y.encodeStateAsUpdate(entry.doc),
    });
    await detach(entry);
    if (!entry.closed) await becomeMirror(entry, "moved");
  }

  function abortQueue(entry: Entry): void {
    entry.queued?.abort();
    entry.queued = null;
  }

  /** A visible mirror waits in line for the lock (§4.2). */
  function queueIfVisible(entry: Entry): void {
    if (!locks || entry.closed || entry.queued) return;
    if (entry.lease.role !== "mirror" || !lifecycle.isVisible()) return;
    const controller = new AbortController();
    entry.queued = controller;
    queueLock(locks, docLockName(entry.docId), controller.signal).then(
      (held) => {
        if (entry.queued === controller) entry.queued = null;
        if (entry.closed || entry.lease.role !== "mirror") {
          held.release();
          return;
        }
        const asked =
          entry.lease.notice === "asking" ||
          entry.lease.notice === "unanswered";
        void becomeWriter(entry, held, asked ? "editing_here" : "promoted");
      },
      (error: unknown) => {
        if (entry.queued === controller) entry.queued = null;
        if (!isAbort(error)) fail(entry, error);
      },
    );
  }

  function clearHandoffTimer(entry: Entry): void {
    if (entry.handoffTimer !== null) clock.clearTimeout(entry.handoffTimer);
    entry.handoffTimer = null;
  }

  async function start(entry: Entry): Promise<void> {
    // A re-open while the last session still closes: its lock and store
    // hold go first, or this tab would mirror itself ("open elsewhere").
    await closing.get(entry.docId);
    if (entry.closed) return;
    if (!locks) {
      const notice = noLocksShown ? null : "no_locks";
      noLocksShown = true;
      await becomeWriter(entry, null, notice);
      return;
    }
    let held: HeldLock | null;
    try {
      held = await tryLock(locks, docLockName(entry.docId));
    } catch (error) {
      fail(entry, error);
      return;
    }
    if (entry.closed) {
      held?.release();
      return;
    }
    if (held) await becomeWriter(entry, held, null);
    else await becomeMirror(entry, null);
  }

  // ---- lifecycle -------------------------------------------------------

  function flushEntry(entry: Entry): Promise<void> {
    return entry.batcher?.flush() ?? Promise.resolve();
  }

  function compact(entry: Entry): Promise<void> {
    const batcher = entry.batcher;
    if (!batcher || entry.closed) return Promise.resolve();
    let stored: (() => Promise<void> | void) | undefined;
    entry.compacting ??= batcher
      .compact(() => {
        const state = Y.encodeStateAsUpdate(entry.doc);
        // Read at the moment the stored state is encoded.
        stored = options.onStoredState?.(entry.docId, entry.doc);
        return state;
      })
      .then(
        async ({ foreign }) => {
          if (foreign) Y.applyUpdate(entry.doc, foreign, STORAGE_ORIGIN);
          await runStoredStep(stored);
        },
        () => {},
      )
      .finally(() => {
        entry.compacting = null;
      });
    return entry.compacting;
  }

  async function close(entry: Entry): Promise<void> {
    closingEntries.add(entry);
    try {
      await closeEntry(entry);
    } finally {
      closingEntries.delete(entry);
    }
  }

  async function closeEntry(entry: Entry): Promise<void> {
    if (entries.get(entry.docId) === entry) entries.delete(entry.docId);
    entry.generation++;
    clearHandoffTimer(entry);
    abortQueue(entry);
    const batcher = entry.batcher;
    if (batcher) {
      const flushed = await batcher.flush().then(
        () => true,
        () => false,
      );
      await entry.compacting;
      if (flushed && batcher.rowsSinceSnapshot > 0) await compact(entry);
    }
    entry.closed = true;
    await detach(entry);
    entry.held?.release();
    entry.held = null;
    entry.channel.close();
    entry.awareness.destroy();
    entry.doc.destroy();
  }

  function startClose(entry: Entry): void {
    entry.releaseTimer = null;
    const done = close(entry).finally(() => {
      if (closing.get(entry.docId) === done) closing.delete(entry.docId);
    });
    closing.set(entry.docId, done);
  }

  /**
   * `pagehide`: journals what each writer hasn't saved, synchronously,
   * since the appends in flight die with the page (#479). Then releases:
   * a held lock keeps the page out of bfcache (§4.3).
   */
  function onPageHide(): void {
    for (const entry of [...entries.values(), ...closingEntries]) {
      const batcher = entry.batcher;
      if (!batcher || !isWriter(entry) || batcher.isHalted) continue;
      const unsaved = batcher.unsaved(UNLOAD_JOURNAL_MAX_BYTES);
      if (unsaved) options.journal?.write(entry.docId, unsaved);
    }
    for (const entry of entries.values()) {
      abortQueue(entry);
      const held = entry.held;
      if (!held) continue;
      entry.held = null;
      entry.generation++;
      setLease(entry, { role: "mirror", notice: "open_elsewhere" });
      setState(entry, { readOnlyReason: "open_elsewhere" });
      // A `pageshow` writer waits for this save before it loads.
      const done = detach(entry).then(() => {});
      closing.set(entry.docId, done);
      void done.finally(() => {
        if (closing.get(entry.docId) === done) closing.delete(entry.docId);
      });
      held.release();
    }
  }

  /** `pageshow` from bfcache: write again if the lock is free, else mirror. */
  function onPageShow(persisted: boolean): void {
    if (!persisted || !locks) return;
    for (const entry of entries.values()) {
      if (entry.lease.role !== "mirror" || entry.closed) continue;
      void tryLock(locks, docLockName(entry.docId))
        .then((held) => {
          if (!held) return becomeMirror(entry, null);
          if (entry.closed || entry.lease.role !== "mirror")
            return held.release();
          return becomeWriter(entry, held, null);
        })
        .catch((error: unknown) => fail(entry, error));
    }
  }

  function onVisibility(visible: boolean): void {
    for (const entry of entries.values()) {
      if (visible) queueIfVisible(entry);
      // A hidden mirror leaves the line, so a visible one is promoted.
      else abortQueue(entry);
      // Hidden: save at once (§2.3).
      if (!visible) void flushEntry(entry).catch(() => {});
    }
  }

  const unlisten = [
    lifecycle.onVisibility(onVisibility),
    lifecycle.onPageHide(onPageHide),
    lifecycle.onPageShow(onPageShow),
  ];

  // ---- handles ---------------------------------------------------------

  function createEntry(docId: string): Entry {
    const doc = new Y.Doc();
    const entry: Entry = {
      docId,
      doc,
      awareness: new Awareness(doc),
      state: INITIAL_STATE,
      listeners: new Set(),
      lease: { role: "pending", notice: null },
      leaseListeners: new Set(),
      refs: 0,
      releaseTimer: null,
      channel: channels(docChannelName(docId)),
      held: null,
      queued: null,
      batcher: null,
      compacting: null,
      storeHeld: false,
      loaded: false,
      generation: 0,
      handoffTimer: null,
      closed: false,
      viewOnly: false,
      synced: false,
    };
    doc.on("update", (update: Uint8Array, origin: unknown) =>
      onUpdate(entry, update, origin),
    );
    entry.channel.onmessage = (event) => onMessage(entry, event.data);
    entries.set(docId, entry);
    void start(entry);
    return entry;
  }

  function handleFor(entry: Entry): DocHandle {
    let released = false;
    return {
      docId: entry.docId,
      doc: entry.doc,
      awareness: entry.awareness,
      provider: null,
      getState: () => entry.state,
      subscribe(listener) {
        entry.listeners.add(listener);
        return () => entry.listeners.delete(listener);
      },
      flush: () => flushEntry(entry),
      release() {
        if (released) return;
        released = true;
        entry.refs--;
        if (entry.refs > 0) return;
        entry.releaseTimer = clock.setTimeout(
          () => startClose(entry),
          RELEASE_DELAY_MS,
        );
      },
    };
  }

  function leaseFor(entry: Entry): DocLeaseControl {
    return {
      getState: () => entry.lease,
      subscribe(listener) {
        entry.leaseListeners.add(listener);
        return () => entry.leaseListeners.delete(listener);
      },
      editHere() {
        if (entry.lease.role !== "mirror" || entry.closed) return;
        setLease(entry, { notice: "asking" });
        // The queued request is the one granted; Edit here never adds one.
        queueIfVisible(entry);
        post(entry, { type: "handoff-request", from: tabId });
        clearHandoffTimer(entry);
        entry.handoffTimer = clock.setTimeout(() => {
          entry.handoffTimer = null;
          if (entry.lease.role === "mirror" && entry.lease.notice === "asking")
            setLease(entry, { notice: "unanswered" });
        }, handoffTimeout);
      },
      editHereAnyway() {
        if (!locks || entry.lease.role !== "mirror" || entry.closed) return;
        abortQueue(entry);
        void stealLock(locks, docLockName(entry.docId)).then(
          (held) => {
            if (entry.closed || entry.lease.role !== "mirror") {
              held.release();
              return;
            }
            return becomeWriter(entry, held, "editing_here");
          },
          (error: unknown) => {
            // Not granted: offer it again rather than fail silently.
            if (!entry.closed) setLease(entry, { notice: "unanswered" });
            if (!isAbort(error)) fail(entry, error);
          },
        );
      },
      cancel() {
        if (entry.lease.role !== "mirror") return;
        clearHandoffTimer(entry);
        setLease(entry, { notice: "open_elsewhere" });
      },
      dismiss() {
        const notice = entry.lease.notice;
        if (
          notice === "promoted" ||
          notice === "no_locks" ||
          notice === "editing_here"
        ) {
          setLease(entry, { notice: null });
        }
      },
    };
  }

  function openDoc(docId: string): DocHandle {
    if (disposed) throw new Error("web doc session disposed");
    const entry = entries.get(docId) ?? createEntry(docId);
    if (entry.releaseTimer !== null) {
      clock.clearTimeout(entry.releaseTimer);
      entry.releaseTimer = null;
    }
    entry.refs++;
    return handleFor(entry);
  }

  /** Resolves once `handle` has a role (writer or mirror) or an error. */
  function settled(handle: DocHandle, docId: string): Promise<void> {
    return new Promise<void>((resolve) => {
      const check = () => {
        const state = handle.getState();
        const role = entries.get(docId)?.lease.role;
        if (state.error || (state.ready && role !== "pending")) {
          stop();
          resolve();
        }
      };
      const stop = handle.subscribe(check);
      check();
    });
  }

  return {
    open: openDoc,
    markSynced(docId) {
      const entry = entries.get(docId);
      if (!entry) return;
      // Early (a fast first sync): becomeWriter reads the flag when it's done.
      entry.synced = true;
      if (!entry.state.authoritative && entry.state.ready)
        setState(entry, { authoritative: true });
    },
    setReadOnly(docId, reason) {
      const entry = entries.get(docId);
      if (!entry) return;
      entry.viewOnly = reason === "view_only";
      const current = entry.state.readOnlyReason;
      // Only `view_only` is the share's to set or clear; a mirror stays
      // `open_elsewhere` and takes it when it becomes the writer.
      if (reason === "view_only" && current === null)
        setState(entry, { readOnlyReason: "view_only" });
      if (reason === null && current === "view_only")
        setState(entry, { readOnlyReason: null });
    },
    async flush() {
      const results = await Promise.allSettled(
        [...entries.values()].map((entry) => flushEntry(entry)),
      );
      const refused = results.find((result) => result.status === "rejected");
      if (refused) throw (refused as PromiseRejectedResult).reason;
    },
    async rename(docId, title) {
      if (!options.setTitle) return;
      const handle = openDoc(docId);
      try {
        await settled(handle, docId);
        const entry = entries.get(docId);
        if (!entry || handle.getState().error) return;
        if (isWriter(entry)) {
          options.setTitle(entry.doc, title);
          await handle.flush();
        } else {
          post(entry, { type: "rename", from: tabId, title });
        }
      } finally {
        handle.release();
      }
    },
    async recoverJournaled(known) {
      const journal = options.journal;
      if (!journal) return;
      for (const docId of journal.ids()) {
        if (!known(docId)) {
          journal.remove(docId);
          continue;
        }
        // Opening it as the writer appends the entry (`becomeWriter`).
        const handle = openDoc(docId);
        try {
          await settled(handle, docId);
          const entry = entries.get(docId);
          if (entry && isWriter(entry) && !handle.getState().error)
            await handle.flush().catch(() => {});
        } finally {
          handle.release();
        }
      }
    },
    hasUnsaved() {
      if (closing.size > 0) return true;
      for (const entry of entries.values()) {
        if ((entry.batcher?.unackedBytes ?? 0) > 0) return true;
      }
      return false;
    },
    lease(docId) {
      const entry = entries.get(docId);
      return entry ? leaseFor(entry) : null;
    },
    async compactNow(docId) {
      const entry = entries.get(docId);
      if (!entry || !isWriter(entry)) return;
      await flushEntry(entry).catch(() => {});
      await compact(entry);
    },
    requestFlush(docId, timeoutMs = FLUSH_REQUEST_TIMEOUT_MS) {
      const local = entries.get(docId);
      if (local && isWriter(local))
        return flushEntry(local).then(
          () => true,
          () => false,
        );
      const channel = channels(docChannelName(docId));
      const id = crypto.randomUUID();
      return new Promise<boolean>((resolve) => {
        const timer = clock.setTimeout(() => finish(false), timeoutMs);
        function finish(answered: boolean) {
          clock.clearTimeout(timer);
          channel.onmessage = null;
          channel.close();
          resolve(answered);
        }
        channel.onmessage = (event) => {
          const message = parseDocChannelMessage(event.data);
          if (message?.type === "flushed" && message.id === id) finish(true);
        };
        channel.postMessage({ type: "flush-request", from: tabId, id });
      });
    },
    async dispose() {
      disposed = true;
      for (const off of unlisten) off();
      const open = [...entries.values()];
      for (const entry of open) {
        if (entry.releaseTimer !== null) clock.clearTimeout(entry.releaseTimer);
        entry.releaseTimer = null;
        startClose(entry);
      }
      await Promise.all([...closing.values()]);
    },
  };
}
