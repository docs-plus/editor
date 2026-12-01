/**
 * A live document's images, the window's half (P4.4d; image store spec
 * §5.3): images a joiner doesn't have are fetched by main
 * (`share.fetchAssets`, with the share's token, never here), and retried
 * until they arrive or there is nothing left to wait for.
 *
 * - **Only live documents ask** ({@link LiveAssets.attach}): a Local
 *   document's missing image stays "not found on this computer" without a
 *   call.
 * - **Batched:** every request made in one microtask for a document is one
 *   call; main fetches two at a time, in the order asked (document order
 *   for {@link LiveAssets.prefetch}).
 * - **Retries after a 404 or a failed connection:** 2 s, 4 s, 8 s … up to
 *   5 min, at once on `asset_available` (`available`) or on a reconnect
 *   (`reconnected`), and never after 24 h: the placeholder stays.
 *   Removed, ended and invalid images are final.
 * - **Views follow along** through {@link LiveAssets.watch}: the placeholder
 *   changes its copy as the reason changes, and refreshes once the bytes
 *   are stored (after `warm`, so the store's synchronous URL is ready).
 *
 * Pure: the IPC call, the clock and the store warm-up are injected.
 */
import type { AssetHex } from "@/lib/assets/asset-ref";
import type { BlobStore, MissingReason } from "@/lib/platform/blob-store";

export type FetchOutcome =
  | "stored"
  | "not_uploaded"
  | "removed"
  | "ended"
  | "offline"
  | "rate_limited"
  | "invalid"
  | "unshared";

export type LiveAssetsClock = {
  now(): number;
  setTimer(ms: number, run: () => void): () => void;
};

export type LiveAssetsDeps = {
  /** `share.fetchAssets`; null when the call itself failed. */
  fetch(
    docId: string,
    hexes: AssetHex[],
  ): Promise<{ hex: string; outcome: FetchOutcome }[] | null>;
  /** Makes the store's synchronous URL ready for stored hashes. */
  warm(hexes: AssetHex[]): Promise<unknown>;
  clock: LiveAssetsClock;
};

export const RETRY_FIRST_MS = 2_000;
export const RETRY_MAX_MS = 5 * 60_000;
export const GIVE_UP_MS = 24 * 60 * 60_000;
/** Hashes in one `share.fetchAssets` (the IPC guard's cap). */
export const FETCH_BATCH = 500;

/** Outcomes that are worth asking again. */
const RETRYABLE: ReadonlySet<FetchOutcome> = new Set([
  "not_uploaded",
  "offline",
  "rate_limited",
]);

type Entry = {
  docId: string;
  reason: MissingReason;
  attempts: number;
  firstMiss: number;
  stopTimer: (() => void) | null;
};

export type LiveAssets = ReturnType<typeof createLiveAssets>;

export function createLiveAssets(deps: LiveAssetsDeps) {
  const live = new Set<string>();
  const entries = new Map<AssetHex, Entry>();
  const watchers = new Map<AssetHex, Set<(present: boolean) => void>>();
  /** Requests waiting for this microtask's call, per document. */
  const batches = new Map<
    string,
    Map<AssetHex, Array<(stored: boolean) => void>>
  >();
  /** Hashes a call is out for: a second request joins the first. */
  const inFlight = new Map<AssetHex, Promise<boolean>>();

  const notify = (hex: AssetHex, present: boolean) => {
    for (const listener of watchers.get(hex) ?? []) listener(present);
  };

  const clearTimer = (entry: Entry | undefined) => {
    entry?.stopTimer?.();
    if (entry) entry.stopTimer = null;
  };

  function schedule(hex: AssetHex, entry: Entry) {
    clearTimer(entry);
    if (deps.clock.now() - entry.firstMiss >= GIVE_UP_MS) return;
    const delay = Math.min(
      RETRY_FIRST_MS * 2 ** Math.max(0, entry.attempts - 1),
      RETRY_MAX_MS,
    );
    entry.stopTimer = deps.clock.setTimer(delay, () => {
      entry.stopTimer = null;
      if (live.has(entry.docId)) void request(entry.docId, hex);
    });
  }

  async function settle(
    docId: string,
    answers: { hex: string; outcome: FetchOutcome }[] | null,
    asked: AssetHex[],
  ): Promise<Map<AssetHex, boolean>> {
    const byHex = new Map(
      (answers ?? []).map((answer) => [answer.hex, answer.outcome]),
    );
    const stored = asked.filter((hex) => byHex.get(hex) === "stored");
    if (stored.length > 0) await deps.warm(stored).catch(() => undefined);
    const result = new Map<AssetHex, boolean>();
    for (const hex of asked) {
      const outcome: FetchOutcome = byHex.get(hex) ?? "offline";
      if (outcome === "stored") {
        clearTimer(entries.get(hex));
        entries.delete(hex);
        result.set(hex, true);
        notify(hex, true);
        continue;
      }
      const reason: MissingReason =
        outcome === "rate_limited" ? "offline" : outcome;
      const now = deps.clock.now();
      const entry: Entry = entries.get(hex) ?? {
        docId,
        reason,
        attempts: 0,
        firstMiss: now,
        stopTimer: null,
      };
      entry.reason = reason;
      entry.attempts += 1;
      entries.set(hex, entry);
      if (RETRYABLE.has(outcome) && live.has(docId)) schedule(hex, entry);
      else clearTimer(entry);
      result.set(hex, false);
      notify(hex, false);
    }
    return result;
  }

  function flush(docId: string) {
    const waiting = batches.get(docId);
    batches.delete(docId);
    if (!waiting) return;
    const hexes = [...waiting.keys()];
    for (let i = 0; i < hexes.length; i += FETCH_BATCH) {
      const asked = hexes.slice(i, i + FETCH_BATCH);
      const call = deps
        .fetch(docId, asked)
        .catch(() => null)
        .then((answers) => settle(docId, answers, asked));
      for (const hex of asked) {
        const done = call.then((result) => result.get(hex) === true);
        inFlight.set(hex, done);
        void done.finally(() => {
          if (inFlight.get(hex) === done) inFlight.delete(hex);
        });
        for (const resolve of waiting.get(hex) ?? []) void done.then(resolve);
      }
    }
  }

  /** Fetches `hex` for a live document; true once its bytes are stored. */
  function request(docId: string, hex: AssetHex): Promise<boolean> {
    if (!live.has(docId)) return Promise.resolve(false);
    const running = inFlight.get(hex);
    if (running) return running;
    return new Promise((resolve) => {
      let batch = batches.get(docId);
      if (!batch) {
        batch = new Map();
        batches.set(docId, batch);
        queueMicrotask(() => flush(docId));
      }
      const resolves = batch.get(hex) ?? [];
      resolves.push(resolve);
      batch.set(hex, resolves);
    });
  }

  /** Retries now every image of `docId` still waiting (a reconnect). */
  function retryWaiting(docId: string) {
    for (const [hex, entry] of entries)
      if (entry.docId === docId && RETRYABLE.has(entry.reason as FetchOutcome))
        void request(docId, hex);
  }

  return {
    /** The document is live: its missing images may be fetched. */
    attach(docId: string): void {
      live.add(docId);
    },
    /** The document closed or stopped being live: no more retries for it. */
    detach(docId: string): void {
      live.delete(docId);
      for (const [hex, entry] of entries)
        if (entry.docId === docId) {
          clearTimer(entry);
          entries.delete(hex);
        }
    },
    isLive: (docId: string) => live.has(docId),
    request,
    /**
     * After a document syncs (a join, every reconnect): every image it
     * references is asked for, in document order; present ones cost main
     * one `has` and come back `stored`.
     */
    prefetch(docId: string, hexes: readonly AssetHex[]): void {
      for (const hex of hexes) void request(docId, hex);
    },
    /** `asset_available` arrived for `hex`: retry it now. */
    available(hex: AssetHex): void {
      const entry = entries.get(hex);
      if (entry && live.has(entry.docId)) void request(entry.docId, hex);
    },
    reconnected: retryWaiting,
    /** Why `hex` isn't here yet, or null (never asked, or stored). */
    reasonOf(hex: AssetHex): MissingReason | null {
      return entries.get(hex)?.reason ?? null;
    },
    /** Calls `listener` with each settle of `hex`; returns its removal. */
    watch(hex: AssetHex, listener: (present: boolean) => void): () => void {
      let set = watchers.get(hex);
      if (!set) {
        set = new Set();
        watchers.set(hex, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) watchers.delete(hex);
      };
    },
    /** Tests: retries scheduled. */
    waiting: () => [...entries.values()].filter((e) => e.stopTimer).length,
  };
}

/**
 * The window's `BlobStore` with live fetching (P4.4d): a miss in a live
 * document asks main to fetch it before it counts as missing, and views can
 * read why an image is missing and follow it until it arrives.
 */
export function withLiveAssets(
  store: BlobStore & Required<Pick<BlobStore, "ensure">>,
  live: LiveAssets,
): BlobStore & Required<Pick<BlobStore, "ensure">> {
  return {
    put: (docId, bytes, mime, origin) => store.put(docId, bytes, mime, origin),
    url: (hex) => store.url(hex),
    async ensure(hex, docId) {
      const url = await store.ensure(hex, docId);
      if (url || !docId || !live.isLive(docId)) return url;
      return (await live.request(docId, hex)) ? store.ensure(hex, docId) : null;
    },
    get: (hex) => store.get(hex),
    has: (hexes) => store.has(hexes),
    recount: (docId, hexes) => store.recount(docId, hexes),
    gc: (now) => store.gc(now),
    missingReason: (hex) => live.reasonOf(hex),
    watchMissing: (hex, listener) => live.watch(hex, listener),
  };
}
