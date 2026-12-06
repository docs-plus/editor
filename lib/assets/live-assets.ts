/**
 * A live document's missing images, retried (P4.4d; image store spec
 * §5.3) until they arrive or there is nothing left to wait for. Shared by
 * the desktop joiner, whose `fetch` asks main (`share.fetchAssets`, with
 * the share's token, never in the window), and the web `/s/` view, whose
 * `fetch` downloads and verifies in the browser (`share-image-retries.ts`).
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
 * - **One retry timer per document** (#343 review): every image due at
 *   that time goes in one call, so 100 images that 404 retry as one call,
 *   never 100 against the window's image budget. A request made while an
 *   image waits out its backoff (a view rebuilt by a decoration) waits
 *   too; only a reconnect, `asset_available` and the sync's prefetch skip
 *   it.
 * - **Rate limits are no reason:** a refused call (the window's budget)
 *   or a server 429 keeps each image's previous reason (`pending` the
 *   first time) and retries on the same backoff; never "offline".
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
  /**
   * `share.fetchAssets`: one outcome per hash, `rate_limited` when the call
   * itself was refused for the window's budget, null when it failed.
   */
  fetch(
    docId: string,
    hexes: AssetHex[],
  ): Promise<{ hex: string; outcome: FetchOutcome }[] | "rate_limited" | null>;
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

/** Reasons a retry is still due for. */
const WAITING: ReadonlySet<MissingReason> = new Set([
  "not_uploaded",
  "offline",
  "pending",
]);

type Entry = {
  docId: string;
  reason: MissingReason;
  attempts: number;
  firstMiss: number;
  /** When the next retry is due, or null (final, or given up). */
  dueAt: number | null;
};

type Answers = { hex: string; outcome: FetchOutcome }[] | "rate_limited" | null;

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
  /** The one retry timer of each document. */
  const timers = new Map<string, { at: number; stop: () => void }>();

  const notify = (hex: AssetHex, present: boolean) => {
    for (const listener of watchers.get(hex) ?? []) listener(present);
  };

  const backoff = (attempts: number) =>
    Math.min(RETRY_FIRST_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);

  /** Sets the document's timer to its earliest due retry, or none. */
  function reschedule(docId: string) {
    let next: number | null = null;
    for (const entry of entries.values())
      if (entry.docId === docId && entry.dueAt !== null)
        next = next === null ? entry.dueAt : Math.min(next, entry.dueAt);
    const current = timers.get(docId);
    if (current && current.at === next) return;
    current?.stop();
    timers.delete(docId);
    if (next === null || !live.has(docId)) return;
    const at = next;
    timers.set(docId, {
      at,
      stop: deps.clock.setTimer(Math.max(0, at - deps.clock.now()), () => {
        timers.delete(docId);
        retryDue(docId);
      }),
    });
  }

  /** Every image of `docId` due now, in one call. */
  function retryDue(docId: string) {
    if (!live.has(docId)) return;
    const now = deps.clock.now();
    for (const [hex, entry] of entries)
      if (entry.docId === docId && entry.dueAt !== null && entry.dueAt <= now)
        void request(docId, hex, { force: true });
    reschedule(docId);
  }

  async function settle(
    docId: string,
    answers: Answers,
    asked: AssetHex[],
  ): Promise<Map<AssetHex, boolean>> {
    const byHex = new Map(
      Array.isArray(answers)
        ? answers.map((answer) => [answer.hex, answer.outcome] as const)
        : [],
    );
    const stored = asked.filter((hex) => byHex.get(hex) === "stored");
    if (stored.length > 0) await deps.warm(stored).catch(() => undefined);
    const now = deps.clock.now();
    const result = new Map<AssetHex, boolean>();
    for (const hex of asked) {
      const outcome: FetchOutcome =
        answers === "rate_limited"
          ? "rate_limited"
          : (byHex.get(hex) ?? "offline");
      if (outcome === "stored") {
        entries.delete(hex);
        result.set(hex, true);
        notify(hex, true);
        continue;
      }
      const previous = entries.get(hex);
      const reason: MissingReason =
        outcome === "rate_limited" ? (previous?.reason ?? "pending") : outcome;
      const entry: Entry = previous ?? {
        docId,
        reason,
        attempts: 0,
        firstMiss: now,
        dueAt: null,
      };
      entry.reason = reason;
      entry.attempts += 1;
      entry.dueAt =
        RETRYABLE.has(outcome) && now - entry.firstMiss < GIVE_UP_MS
          ? now + backoff(entry.attempts)
          : null;
      entries.set(hex, entry);
      result.set(hex, false);
      notify(hex, false);
    }
    reschedule(docId);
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
        .catch((): Answers => null)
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

  /**
   * Fetches `hex` for a live document; true once its bytes are stored. An
   * image waiting out its backoff answers false at once, without a call,
   * unless `force` (a reconnect, `asset_available`, the sync's prefetch).
   */
  function request(
    docId: string,
    hex: AssetHex,
    options: { force?: boolean } = {},
  ): Promise<boolean> {
    if (!live.has(docId)) return Promise.resolve(false);
    const running = inFlight.get(hex);
    if (running) return running;
    const entry = entries.get(hex);
    if (
      !options.force &&
      entry?.dueAt != null &&
      entry.dueAt > deps.clock.now()
    )
      return Promise.resolve(false);
    if (entry) entry.dueAt = null;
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

  return {
    /** The document is live: its missing images may be fetched. */
    attach(docId: string): void {
      live.add(docId);
    },
    /** The document closed or stopped being live: no more retries for it. */
    detach(docId: string): void {
      live.delete(docId);
      timers.get(docId)?.stop();
      timers.delete(docId);
      for (const [hex, entry] of entries)
        if (entry.docId === docId) entries.delete(hex);
    },
    isLive: (docId: string) => live.has(docId),
    /** The documents attached now (the web's `get` has no document id). */
    liveDocs: (): string[] => [...live],
    request: (docId: string, hex: AssetHex) => request(docId, hex),
    /**
     * After a document syncs (a join, every reconnect): every image it
     * references is asked for, in document order; present ones cost main
     * one `has` and come back `stored`.
     */
    prefetch(docId: string, hexes: readonly AssetHex[]): void {
      for (const hex of hexes) void request(docId, hex, { force: true });
    },
    /** `asset_available` arrived for `hex`: retry it now. */
    available(hex: AssetHex): void {
      const entry = entries.get(hex);
      if (entry && live.has(entry.docId))
        void request(entry.docId, hex, { force: true });
    },
    /** Retries now every image of `docId` still waiting (a reconnect). */
    reconnected(docId: string): void {
      for (const [hex, entry] of entries)
        if (entry.docId === docId && WAITING.has(entry.reason))
          void request(docId, hex, { force: true });
    },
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
    /** Tests: retry timers running (one per document at most). */
    timers: () => timers.size,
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

const HEX = /^[0-9a-f]{64}$/;

/**
 * The image hash of a server's `asset_available` message (P4.4d, contract
 * `ShareAssetAvailableMessage`), or null for anything else.
 */
export function assetAvailableHex(payload: string): AssetHex | null {
  try {
    const message = JSON.parse(payload) as { t?: unknown; h?: unknown };
    return message.t === "asset_available" &&
      typeof message.h === "string" &&
      HEX.test(message.h)
      ? (message.h as AssetHex)
      : null;
  } catch {
    return null;
  }
}
