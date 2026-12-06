import * as Y from "yjs";

/**
 * Bump when the editor schema changes in a way old local copies must not be
 * merged into: every copy under an older epoch is ignored and cleared.
 */
export const OFFLINE_CACHE_EPOCH = 1;
/**
 * Namespace for copies written by schema-aware bundles. Hardcoded, never
 * derived from CLIENT_SCHEMA: pre-N bundles only read and prune keys without
 * it, so they can never load or merge these copies.
 */
export const OFFLINE_NAMESPACE = "s2";
/** Copies older than this are dropped. Keep below TOMBSTONE_RETENTION_DAYS. */
export const OFFLINE_DOC_MAX_AGE_DAYS = 14;
/** At most this many documents are kept on the device. */
export const OFFLINE_MAX_DOCS = 30;
/**
 * At most this many client ids are remembered per document (#422): the
 * ones written under most recently.
 */
export const OFFLINE_MAX_CLIENT_IDS = 32;
/**
 * The stored clock of a client id whose items moved to a fresh id
 * (`overlap-recovery.ts`): nothing under it is this device's any more.
 */
export const GIVEN_UP = Number.MAX_SAFE_INTEGER;
/** Version of the stored client clocks; any other version reads as none. */
const CLIENT_CLOCKS_VERSION = 1;
/** Yjs client ids are unsigned 32-bit integers. */
const MAX_CLIENT_ID = 0xffff_ffff;
/** Origin for updates applied from the local copy. */
export const LOCAL_ORIGIN = Symbol("tinydocy-local-copy");

const DAY_MS = 24 * 60 * 60 * 1000;
const DB_NAME = "tinydocy-offline";
const STORE = "docs";

export type StoredDoc = {
  /** `<epoch>:<server host>~s2:<document name>`, or the legacy `<epoch>:<server host>:<document name>` */
  key: string;
  name: string;
  update: Uint8Array;
  updatedAt: number;
  /**
   * Unique per save, so a tab can tell its own last write from another
   * tab's. Absent on copies written by older bundles.
   */
  writeId?: string;
  /**
   * The client ids this device wrote the document under, with the clock
   * the server last acknowledged of each ({@link StoredClientClocks}).
   * Read through {@link parseClientClocks}: absent on copies written by
   * older bundles, and anything malformed reads as none.
   */
  clients?: unknown;
};

/**
 * Client ids this device wrote a document under, each with the clock the
 * server last acknowledged of it, most recent first (#422). A page load
 * writes under a fresh id; one restored from the device copy takes these
 * in, so it checks the ids earlier page loads wrote under as its own.
 */
export type ClientClocks = readonly (readonly [
  client: number,
  clock: number,
])[];

/** How {@link ClientClocks} are stored next to a copy. */
type StoredClientClocks = {
  v: typeof CLIENT_CLOCKS_VERSION;
  clocks: [client: number, clock: number][];
};

/** A session's {@link ClientClocks}, as it saves them. */
export type SessionClientClocks = {
  /** The ids it wrote under, its current one first. */
  own: ClientClocks;
  /** The ids it took in from the copy, in their stored order. */
  restored: ClientClocks;
};

/** What a session saves and restores of its {@link ClientClocks}. */
export type ClientClocksBinding = {
  saved(): Promise<SessionClientClocks>;
  /**
   * Takes in the clocks stored with the copy; the provider attaches once it
   * settles.
   */
  restore(clocks: ClientClocks): Promise<void>;
  /** Calls `save` when the clocks move without a document change. */
  watch(save: () => void): () => void;
  /**
   * Called synchronously as a save captures the document, before the copy
   * can land: records what the session sent (`sent-record.ts`, #442).
   */
  captured?(): void;
};

/** Persistence backend: IndexedDB in browsers, a Map in tests. */
export interface DocStoreBackend {
  get(key: string): Promise<StoredDoc | undefined>;
  put(doc: StoredDoc): Promise<void>;
  /**
   * Writes `{ ...doc, ...merge(stored) }` under `doc.key`, reading and
   * writing with no other writer in between, so two tabs saving one
   * document never drop each other's edits. `merge` is synchronous; if it
   * throws, nothing is written and the promise rejects with that error.
   */
  putMerged(
    doc: Omit<StoredDoc, "update" | "clients">,
    merge: (
      stored: StoredDoc | undefined,
    ) => Pick<StoredDoc, "update" | "clients">,
  ): Promise<void>;
  delete(key: string): Promise<void>;
  /**
   * Deletes `key` only if it still holds a copy with this `updatedAt` and
   * byte length, checked and deleted atomically. True if it was deleted.
   */
  deleteIfUnchanged(key: string, expected: WriteStamp): Promise<boolean>;
  all(): Promise<StoredDoc[]>;
  clear(): Promise<void>;
}

export function storeKey(serverHost: string, name: string): string {
  return `${OFFLINE_CACHE_EPOCH}:${serverHost}~${OFFLINE_NAMESPACE}:${name}`;
}

/** Key pre-N bundles read and write; merged into `storeKey` on load. */
export function legacyStoreKey(serverHost: string, name: string): string {
  return `${OFFLINE_CACHE_EPOCH}:${serverHost}:${name}`;
}

/** When a copy was saved and how many bytes it stored (legacy copies). */
export type WriteStamp = { updatedAt: number; byteLength: number };

/** The saved copy plus a legacy copy still waiting to be merged. */
export type LoadedCopy = {
  current: Uint8Array | null;
  legacy: StoredDoc | null;
  /** Stored with the current copy; empty without one. */
  clients: ClientClocks;
};

const isClientId = (value: unknown): value is number =>
  Number.isInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= MAX_CLIENT_ID;

const isClock = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/**
 * The client clocks stored with a copy, or none when the record is absent,
 * of another version or malformed in any way (a client id twice, more than
 * {@link OFFLINE_MAX_CLIENT_IDS}, a clock that isn't a safe integer).
 */
export function parseClientClocks(value: unknown): ClientClocks {
  if (typeof value !== "object" || value === null) return [];
  const { v, clocks } = value as Partial<StoredClientClocks>;
  if (v !== CLIENT_CLOCKS_VERSION || !Array.isArray(clocks)) return [];
  if (clocks.length > OFFLINE_MAX_CLIENT_IDS) return [];
  const seen = new Set<number>();
  for (const entry of clocks as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 2) return [];
    const [client, clock] = entry;
    if (!isClientId(client) || !isClock(clock) || seen.has(client)) return [];
    seen.add(client);
  }
  return clocks;
}

/**
 * The ids the saving session wrote under first, then the stored ones in
 * their order, then any it took in that the store lacks: another tab's save
 * never moves ids it only took in ahead of ids written since. An id in both
 * keeps the higher clock; both are acknowledgements, and the session that
 * gave an id up marks it {@link GIVEN_UP}. Past
 * {@link OFFLINE_MAX_CLIENT_IDS}, given-up ids go first, then the oldest.
 */
export function mergeClientClocks(
  session: SessionClientClocks,
  stored: unknown,
): StoredClientClocks {
  const merged = new Map<number, number>();
  for (const [client, clock] of [
    ...session.own,
    ...parseClientClocks(stored),
    ...session.restored,
  ]) {
    if (!isClientId(client) || !isClock(clock)) continue;
    merged.set(client, Math.max(merged.get(client) ?? 0, clock));
  }
  return {
    v: CLIENT_CLOCKS_VERSION,
    clocks: newestClocks([...merged]),
  };
}

/** At most {@link OFFLINE_MAX_CLIENT_IDS} of `clocks`, dropping given-up ids first. */
function newestClocks(
  clocks: [client: number, clock: number][],
): [client: number, clock: number][] {
  let excess = clocks.length - OFFLINE_MAX_CLIENT_IDS;
  if (excess <= 0) return clocks;
  const kept = [...clocks];
  for (let index = kept.length - 1; index >= 0 && excess > 0; index--) {
    if (kept[index][1] !== GIVEN_UP) continue;
    kept.splice(index, 1);
    excess--;
  }
  return kept.slice(0, OFFLINE_MAX_CLIENT_IDS);
}

function isUnchanged(
  doc: StoredDoc | undefined,
  expected: WriteStamp,
): boolean {
  return (
    doc !== undefined &&
    doc.updatedAt === expected.updatedAt &&
    doc.update.byteLength === expected.byteLength
  );
}

function isCurrent(doc: StoredDoc, now: number): boolean {
  return (
    doc.key.startsWith(`${OFFLINE_CACHE_EPOCH}:`) &&
    now - doc.updatedAt < OFFLINE_DOC_MAX_AGE_DAYS * DAY_MS
  );
}

/**
 * `mergeIntoStored`, plus whether the result holds nothing beyond `update`
 * (`own`): only then may the caller's next save skip the merge on this
 * write's id. A write that took in edits the caller lacks (a copy read
 * after the hydrate timeout, another tab's save) must be merged again, or
 * the next save would drop them.
 */
function mergeStored(
  stored: StoredDoc | undefined,
  update: Uint8Array,
  now: number,
  lastWriteId?: string,
): { merged: Uint8Array; own: boolean } {
  if (!stored || !isCurrent(stored, now)) return { merged: update, own: true };
  if (lastWriteId !== undefined && stored.writeId === lastWriteId) {
    return { merged: update, own: true };
  }
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    const before = Y.snapshot(doc);
    Y.applyUpdate(doc, stored.update);
    if (Y.equalSnapshots(before, Y.snapshot(doc))) {
      return { merged: update, own: true };
    }
    return { merged: Y.encodeStateAsUpdate(doc), own: false };
  } finally {
    doc.destroy();
  }
}

/**
 * What to store when saving `update` over `stored`: both merged, so a save
 * never drops edits only the stored copy holds (a copy read after the
 * hydrate timeout, another tab's save). Returns `update` itself when there
 * is nothing to keep: no copy, an expired or other-epoch copy, the caller's
 * own last write (`lastWriteId`), or a copy `update` already contains.
 * Merges through a temporary doc, not `Y.mergeUpdates`, so deleted content
 * is garbage-collected instead of kept forever. Throws if either update
 * does not decode.
 */
export function mergeIntoStored(
  stored: StoredDoc | undefined,
  update: Uint8Array,
  now: number,
  lastWriteId?: string,
): Uint8Array {
  return mergeStored(stored, update, now, lastWriteId).merged;
}

/** Local copies of collaborative documents, scoped to one collab server. */
export class LocalDocStore {
  /** Per document, the last queued save, retirement or removal. */
  private readonly tails = new Map<string, Promise<unknown>>();
  /** Per document, how many removals were queued (see `generation`). */
  private readonly removals = new Map<string, number>();

  constructor(
    private readonly backend: DocStoreBackend,
    private readonly serverHost: string,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Runs `op` once every earlier write or removal of `name` has settled, so
   * a removal lands after a save begun before it (a closed or deleted
   * document is never written back), whatever order the backend keeps.
   */
  private serialize<T>(name: string, op: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(name) ?? Promise.resolve()).then(op);
    const tail = result.then(
      () => {},
      () => {},
    );
    this.tails.set(name, tail);
    void tail.then(() => {
      if (this.tails.get(name) === tail) this.tails.delete(name);
    });
    return result;
  }

  /** Both copies of `name`, or null if neither exists (expired ones are deleted). */
  async load(name: string): Promise<LoadedCopy | null> {
    const current = await this.read(storeKey(this.serverHost, name));
    const legacy = await this.read(legacyStoreKey(this.serverHost, name));
    if (!current && !legacy) return null;
    return {
      current: current?.update ?? null,
      legacy,
      clients: parseClientClocks(current?.clients),
    };
  }

  private async read(key: string): Promise<StoredDoc | null> {
    const stored = await this.backend.get(key);
    if (!stored) return null;
    if (!isCurrent(stored, this.now())) {
      await this.backend.delete(key);
      return null;
    }
    return stored;
  }

  /**
   * Deletes the legacy copy once it is merged and saved, unless a pre-N tab
   * rewrote it since `legacy` was loaded. True if it was deleted.
   */
  retireLegacy(name: string, legacy: StoredDoc): Promise<boolean> {
    return this.serialize(name, () =>
      this.backend.deleteIfUnchanged(legacyStoreKey(this.serverHost, name), {
        updatedAt: legacy.updatedAt,
        byteLength: legacy.update.byteLength,
      }),
    );
  }

  /**
   * Bumped by every `remove(name)`. A binding saves with the generation of
   * its session (captured before the copy is read), so once a copy is
   * removed, a binding of an older session (a releasing one no tab close or
   * deletion could reach, or one rebound after the hydrate timeout) never
   * writes it back.
   */
  generation(name: string): number {
    return this.removals.get(name) ?? 0;
  }

  /**
   * Merges `update` into the stored copy, unless `name` was removed since
   * `generation`. `lastWriteId` is the id this caller's previous save
   * resolved with; when the stored copy still carries it, the merge is
   * skipped. The copy is read, merged and written in one backend step (one
   * IndexedDB transaction), so another tab's save cannot land in between.
   * Resolves this write's id when the written copy holds nothing beyond
   * `update`; undefined when the save was dropped or took in edits the
   * caller lacks, so its next save merges again. A failed read or merge
   * rejects and leaves the stored copy untouched. `clients` are merged into
   * the stored client clocks ({@link mergeClientClocks}).
   */
  save(
    name: string,
    update: Uint8Array,
    generation = this.generation(name),
    lastWriteId?: string,
    clients: SessionClientClocks = { own: [], restored: [] },
  ): Promise<string | undefined> {
    return this.serialize(name, async () => {
      if (generation !== this.generation(name)) return undefined;
      const key = storeKey(this.serverHost, name);
      const now = this.now();
      const writeId = crypto.randomUUID();
      // Until the backend runs the merge, assume it took in edits, so an id
      // is never resolved for bytes this save did not produce.
      let own = false;
      await this.backend.putMerged(
        { key, name, updatedAt: now, writeId },
        (stored) => {
          const result = mergeStored(stored, update, now, lastWriteId);
          own = result.own;
          const current = stored && isCurrent(stored, now);
          return {
            update: result.merged,
            clients: mergeClientClocks(
              clients,
              current ? stored.clients : undefined,
            ),
          };
        },
      );
      return own ? writeId : undefined;
    });
  }

  remove(name: string): Promise<void> {
    this.removals.set(name, this.generation(name) + 1);
    return this.serialize(name, async () => {
      await this.backend.delete(storeKey(this.serverHost, name));
      await this.backend.delete(legacyStoreKey(this.serverHost, name));
    });
  }

  async clear(): Promise<void> {
    await this.backend.clear();
  }

  /**
   * "Delete offline copies": every copy except this server's copies of the
   * documents in `keep` (the same rule as `prune`'s `keep` argument: the
   * documents this tab has open or holds unsynced edits for). Other
   * servers' copies go too.
   */
  async clearExcept(keep: ReadonlySet<string>): Promise<void> {
    if (keep.size === 0) return this.clear();
    const prefixes = [
      storeKey(this.serverHost, ""),
      legacyStoreKey(this.serverHost, ""),
    ];
    for (const doc of await this.backend.all()) {
      const ours = prefixes.some((prefix) => doc.key.startsWith(prefix));
      if (ours && keep.has(doc.name)) continue;
      await this.backend.delete(doc.key);
    }
  }

  /**
   * Deletes expired and other-epoch copies, copies whose names `isWanted`
   * rejects, and the least recently saved documents beyond `maxDocs` (both
   * keys of a document count once and go together). Names in `keep` (open
   * or unsynced documents) are never deleted. Current and legacy keys of
   * this server follow the same rules.
   */
  async prune({
    keep,
    isWanted = () => true,
    maxDocs = OFFLINE_MAX_DOCS,
  }: {
    keep: ReadonlySet<string>;
    isWanted?: (name: string) => boolean;
    maxDocs?: number;
  }): Promise<string[]> {
    const now = this.now();
    const prefixes = [
      storeKey(this.serverHost, ""),
      legacyStoreKey(this.serverHost, ""),
    ];
    const docs = await this.backend.all();
    const removed: string[] = [];
    const survivors: StoredDoc[] = [];
    for (const doc of docs) {
      const ours = prefixes.some((prefix) => doc.key.startsWith(prefix));
      const stale = !isCurrent(doc, now);
      if (keep.has(doc.name) && ours && !stale) {
        survivors.push(doc);
        continue;
      }
      if (!ours && !stale) continue; // another server's live copy
      if (stale || !isWanted(doc.name)) {
        await this.backend.delete(doc.key);
        removed.push(doc.name);
      } else {
        survivors.push(doc);
      }
    }
    const byName = new Map<string, StoredDoc[]>();
    for (const doc of survivors) {
      byName.set(doc.name, [...(byName.get(doc.name) ?? []), doc]);
    }
    const lastSaved = (copies: StoredDoc[]) =>
      Math.max(...copies.map((doc) => doc.updatedAt));
    const evictable = [...byName]
      .filter(([name]) => !keep.has(name))
      .sort(([, a], [, b]) => lastSaved(a) - lastSaved(b));
    let excess = byName.size - maxDocs;
    for (const [name, copies] of evictable) {
      if (excess <= 0) break;
      for (const doc of copies) await this.backend.delete(doc.key);
      removed.push(name);
      excess--;
    }
    return [...new Set(removed)];
  }
}

export type LocalBinding = {
  /** Resolves once the local copy (if any) is applied; true if it had content. */
  hydrated: Promise<boolean>;
  /**
   * Writes pending changes now, or waits for a write already under way;
   * with `force`, writes the copy even when nothing is pending (another
   * tab deleted the offline copies).
   */
  flush(force?: boolean): Promise<void>;
  destroy(): void;
};

/**
 * Mirrors `doc` into the store: applies the saved copy first (with
 * LOCAL_ORIGIN), then merges its state into the stored copy shortly after
 * every change, local or remote. A legacy copy is merged too, saved under
 * the current key, and only then retired. With `clientClocks`, the stored
 * client clocks are restored with the copy and every save merges in the
 * session's own. Storage errors never break editing; they only disable the
 * local copy for this document.
 */
export function bindLocalCopy(
  doc: Y.Doc,
  name: string,
  store: LocalDocStore,
  {
    debounceMs = 750,
    hydrate = true,
    generation = store.generation(name),
    clientClocks,
  }: {
    debounceMs?: number;
    /** False to only save (the copy was not read in time). */
    hydrate?: boolean;
    /**
     * The store's generation when the session began (default: now). Saves
     * are dropped once `name` is removed after it, even if nothing
     * destroyed this binding.
     */
    generation?: number;
    /** The session's client clocks (#422), saved with every write. */
    clientClocks?: ClientClocksBinding;
  } = {},
): LocalBinding {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let disabled = false;
  let migration: Promise<void> | undefined;
  // The id of this binding's last write, set only when that write held
  // nothing `doc` lacks: while the stored copy still carries it, the next
  // save skips the merge.
  let lastWriteId: string | undefined;
  const save = async (update: Uint8Array) => {
    const clients = await clientClocks?.saved();
    lastWriteId = await store.save(
      name,
      update,
      generation,
      lastWriteId,
      clients,
    );
  };

  // The last write begun: a flush waits for one already under way, so a
  // session's last save lands before it lets its client id locks go.
  let writing: Promise<void> = Promise.resolve();
  const write = () => {
    timer = undefined;
    if (disabled || destroyed) return writing;
    writing = (async () => {
      try {
        const update = Y.encodeStateAsUpdate(doc);
        clientClocks?.captured?.();
        await save(update);
      } catch {
        disabled = true;
      }
    })();
    return writing;
  };
  const schedule = () => {
    if (disabled || destroyed) return;
    clearTimeout(timer);
    timer = setTimeout(write, debounceMs);
  };
  const onUpdate = (_update: Uint8Array, origin: unknown) => {
    if (origin !== LOCAL_ORIGIN) schedule();
  };
  let unwatch = () => {};

  // LOCAL_ORIGIN updates never reach onUpdate, so the merged state is saved
  // explicitly; the legacy copy is deleted only once that save succeeded.
  // After destroy nothing is written: a removal (tab closed, document
  // deleted) deletes both keys and waits for the save already queued, and
  // without one the next load merges the kept legacy copy again.
  const migrate = async (legacy: StoredDoc, merged: Uint8Array) => {
    if (destroyed) return;
    try {
      await save(merged);
    } catch {
      disabled = true;
      return;
    }
    if (destroyed) return;
    try {
      await store.retireLegacy(name, legacy);
    } catch {
      // Kept; the next load merges it again.
    }
  };

  const hydrated = (hydrate ? store.load(name) : Promise.resolve(null))
    .then(async (copy) => {
      if (destroyed || !copy) return false;
      if (copy.current) Y.applyUpdate(doc, copy.current, LOCAL_ORIGIN);
      await clientClocks?.restore(copy.clients);
      if (destroyed) return false;
      if (copy.legacy) {
        Y.applyUpdate(doc, copy.legacy.update, LOCAL_ORIGIN);
        migration = migrate(copy.legacy, Y.encodeStateAsUpdate(doc));
      }
      return true;
    })
    .catch(() => {
      disabled = true;
      return false;
    })
    .finally(() => {
      if (destroyed) return;
      doc.on("update", onUpdate);
      if (clientClocks) unwatch = clientClocks.watch(schedule);
    });

  return {
    hydrated,
    async flush(force = false) {
      await migration;
      if (!timer && !force) return writing;
      clearTimeout(timer);
      await write();
    },
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      doc.off("update", onUpdate);
      unwatch();
    },
  };
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** IndexedDB backend, or null where IndexedDB is unavailable (SSR, some private modes). */
export function createIndexedDbBackend(): DocStoreBackend | null {
  if (typeof indexedDB === "undefined") return null;
  let dbPromise: Promise<IDBDatabase> | null = null;
  const open = () => {
    dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE, { keyPath: "key" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  };
  const withStore = async <T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const db = await open();
    return request(run(db.transaction(STORE, mode).objectStore(STORE)));
  };
  /**
   * Runs `run` in one readwrite transaction and settles on commit, not on
   * request success: a write that later aborts (quota) must reject, or the
   * caller would treat an unsaved copy as saved.
   */
  const commit = async <T>(
    run: (store: IDBObjectStore, done: (value: T) => void) => void,
  ): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
      run(tx.objectStore(STORE), (value) => {
        result = value;
      });
    });
  };
  return {
    get: (key) => withStore("readonly", (s) => s.get(key)),
    put: (doc) =>
      commit<void>((s) => {
        s.put(doc);
      }),
    // Read, merge and write in one transaction with no await in between,
    // so another tab's save cannot land after the read.
    putMerged: (doc, merge) => {
      let mergeError: unknown;
      return commit<void>((s) => {
        const req = s.get(doc.key);
        req.onsuccess = () => {
          try {
            s.put({
              ...doc,
              ...merge(req.result as StoredDoc | undefined),
            });
          } catch (error) {
            mergeError = error;
            s.transaction.abort();
          }
        };
      }).catch((error) => Promise.reject(mergeError ?? error));
    },
    delete: (key) =>
      commit<void>((s) => {
        s.delete(key);
      }),
    // Check and delete in one transaction with no await in between, so a
    // pre-N tab cannot rewrite the copy after the check.
    deleteIfUnchanged: (key, expected) =>
      commit<boolean>((s, done) => {
        done(false);
        const req = s.get(key);
        req.onsuccess = () => {
          if (!isUnchanged(req.result as StoredDoc | undefined, expected)) {
            return;
          }
          s.delete(key);
          done(true);
        };
      }),
    all: () => withStore("readonly", (s) => s.getAll()),
    clear: () =>
      commit<void>((s) => {
        s.clear();
      }),
  };
}

/** In-memory backend for tests and environments without IndexedDB. */
export function createMemoryBackend(): DocStoreBackend {
  const docs = new Map<string, StoredDoc>();
  return {
    get: async (key) => docs.get(key),
    put: async (doc) => {
      docs.set(doc.key, doc);
    },
    putMerged: async (doc, merge) => {
      docs.set(doc.key, { ...doc, ...merge(docs.get(doc.key)) });
    },
    delete: async (key) => {
      docs.delete(key);
    },
    deleteIfUnchanged: async (key, expected) => {
      if (!isUnchanged(docs.get(key), expected)) return false;
      docs.delete(key);
      return true;
    },
    all: async () => [...docs.values()],
    clear: async () => docs.clear(),
  };
}
