/**
 * `IdbDocumentIndex`: the web library's `LibraryIndex` over IndexedDB (web
 * library §2.2, §4.1 "Index writer", §7.2; W2b, built with W5).
 *
 * The rows are the truth, with the desktop engine's meaning, so a
 * `library.json` round-trips: `docs` (folder, Manual order, pin, opened,
 * trash group), `folders`, `tags` and `doc_tags`, plus the list choices in
 * `meta`. The index loads every row once, answers from memory, and applies
 * each operation to its snapshot synchronously, as the contract asks; the
 * write follows in one `strict` transaction, in order, and bumps `meta.rev`.
 *
 * - **Content columns are never written here.** A document's title,
 *   snippet, size and modified time belong to `IdbDocStore`'s appends, so
 *   index writes patch only the index columns of the stored row, read in
 *   the same transaction. A rename edits the title heading through a
 *   session (`renameTitle`), never the column (offline revision §4.2 G4).
 * - **Other tabs** (any tab may write the index, §4.1): every write posts
 *   on BroadcastChannel `tinydocy-library`; a tab that hears one, comes
 *   back from bfcache or becomes visible reloads the rows once its own
 *   writes are done (the rev feed). Rows are put whole only for folders
 *   and tags, which nothing else writes.
 * - **Unload journal** (#484): an operation shows at once, but its write
 *   settles later, and a page that unloads first loses it (the browser
 *   aborts the transaction). So `pagehide` writes the changes not yet
 *   stored to `unload-journal`, and the next `open` replays them, in
 *   order, before it reads the rows. Each write also stores the commit
 *   marker (`INDEX_WRITER_KEY`: a counter, the tab and its write's
 *   sequence number), so the replay knows what committed. It applies an
 *   entry only while that tab's writes are the newest index writes, so it
 *   never brings back what another tab deleted or undoes a newer change.
 */
import {
  canCreateFolderIn,
  checkMove,
  indexFolders,
} from "@/lib/library/folder-rules";
import {
  appendedManualKey,
  compareManual,
  renumberManual,
} from "@/lib/library/list-rows";
import { cleanListViewPrefs } from "@/lib/library/list-view";
import {
  cleanTagName,
  findTagByName,
  MAX_TAGS_PER_DOC,
  tagNameKey,
} from "@/lib/library/tag-rules";
import { isNewDocumentId } from "@/lib/platform/document-id";
import type {
  DocumentEntry,
  FolderEntry,
  FolderRestoreResult,
  LibraryIndex,
  LibraryIndexListener,
  LibraryIndexSnapshot,
  LibraryItemRef,
  ListViewPrefs,
  MoveResult,
  RestorableEntry,
  RestoreResult,
  TagEntry,
  TagRenameResult,
  TrashedFolder,
  TrashedItem,
  TrashResult,
} from "@/lib/platform/document-index";
import { normalizeSearchText } from "@/lib/search/normalize";
import { type HeldLock, type LocksLike, tryLock } from "@/lib/web-locks";

import { MAX_SNIPPET_LENGTH, MAX_TITLE_LENGTH } from "./idb-doc-store";
import type { LibraryDb, TransactionControl } from "./library-db";
import { bumpRev, mintLinkKey } from "./library-docs";
import {
  type DocRow,
  type FolderRow,
  listKey,
  type MetaRow,
  NO_KEY,
  STORES,
  type StoreName,
  staleFlag,
} from "./library-schema";
import type { IndexJournal, IndexJournalEntry } from "./unload-journal";
import { docLockName, withMaintenance } from "./web-lease";

/** Every store a purged document has rows in. */
const PURGED_STORES = [
  STORES.docs,
  STORES.snapshots,
  STORES.updates,
  STORES.docTags,
  STORES.docView,
  STORES.md,
  STORES.links,
  STORES.headings,
  STORES.docBlobs,
  STORES.importSources,
  STORES.remotes,
] as const;

/**
 * What one append changed in a document's row, as `IdbDocStore` stored it
 * (§2.2 "An append bumps meta.rev only when the title or snippet
 * changes"): sent to the other tabs as `{ changes }`.
 */
export type ContentChange = {
  id: string;
  title?: string;
  snippet?: string;
  modifiedAt: number;
};

function isContentChange(value: unknown): value is ContentChange {
  const change = value as Partial<ContentChange> | null;
  return (
    !!change &&
    typeof change.id === "string" &&
    typeof change.modifiedAt === "number" &&
    (change.title === undefined || typeof change.title === "string") &&
    (change.snippet === undefined || typeof change.snippet === "string")
  );
}

/** The channel every tab's index writes are announced on (§4.1). */
export const LIBRARY_CHANNEL = "tinydocy-library";

/** `meta` key of the list choices of every place (`listPlaceKey`). */
export const LIST_VIEWS_KEY = "list_views";

/**
 * `meta` key of the index commit marker (#484), written by every index
 * write in its own transaction: which write committed last.
 */
export const INDEX_WRITER_KEY = "index_writer";

/** The commit marker: a counter, and the tab and write that set it. */
export type IndexWriterMark = { rev: number; tab: string; seq: number };

function isWriterMark(value: unknown): value is IndexWriterMark {
  const mark = value as Partial<IndexWriterMark> | null;
  return (
    typeof mark?.rev === "number" &&
    typeof mark.tab === "string" &&
    typeof mark.seq === "number"
  );
}

const UNTITLED = "Untitled";
const NAME_CAP = 200;

/** The part of `BroadcastChannel` the index uses. */
export type IndexChannel = {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
};

/** A `tags` row. */
export type TagRow = {
  id: string;
  name: string;
  name_key: string;
  color: string | null;
};

/** A `doc_tags` row. */
export type DocTagRow = { doc_id: string; tag_id: string };

/** The columns an index write may change on a `docs` row. */
type DocPatch = Partial<
  Pick<
    DocRow,
    | "folder_id"
    | "sort_key"
    | "pin_key"
    | "pinned"
    | "opened_at"
    | "trashed_at"
    | "trash_group"
    | "trashed_from"
  >
>;

/** One write: everything one operation changed, in one transaction. */
type Change = {
  newDocs?: DocRow[];
  docs?: Map<string, DocPatch>;
  folders?: FolderRow[];
  tags?: TagRow[];
  dropTags?: string[];
  addDocTags?: DocTagRow[];
  dropDocTags?: DocTagRow[];
  listViews?: Record<string, Partial<ListViewPrefs>>;
  /** Purged from the Trash: every row of these documents goes. */
  dropDocs?: string[];
  dropFolders?: string[];
  /** `opened_at` only: `relaxed` is enough (§2.3). */
  relaxed?: boolean;
};

/** Every row the index reads. */
export type LibraryRows = {
  docs: DocRow[];
  folders: FolderRow[];
  tags: TagRow[];
  docTags: DocTagRow[];
  listViews: Record<string, Partial<ListViewPrefs>>;
  /** The commit marker as read; absent before any marked write. */
  writer?: IndexWriterMark | null;
};

/** Loads every row the index needs, in one readonly transaction. */
export function readLibraryRows(library: LibraryDb): Promise<LibraryRows> {
  return library.run<LibraryRows>(
    [STORES.docs, STORES.folders, STORES.tags, STORES.docTags, STORES.meta],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const docs = tx.objectStore(STORES.docs).getAll();
      const folders = tx.objectStore(STORES.folders).getAll();
      const tags = tx.objectStore(STORES.tags).getAll();
      const docTags = tx.objectStore(STORES.docTags).getAll();
      const views = tx.objectStore(STORES.meta).get(LIST_VIEWS_KEY);
      const writer = tx.objectStore(STORES.meta).get(INDEX_WRITER_KEY);
      // Requests complete in order: every result is in by the last one.
      writer.onsuccess = guard(() => {
        const value = (views.result as MetaRow | undefined)?.value;
        const mark = (writer.result as MetaRow | undefined)?.value;
        done({
          writer: isWriterMark(mark) ? mark : null,
          docs: (docs.result as DocRow[]).filter((row) => row.kind === "doc"),
          folders: folders.result as FolderRow[],
          tags: tags.result as TagRow[],
          docTags: docTags.result as DocTagRow[],
          listViews:
            value && typeof value === "object"
              ? (value as Record<string, Partial<ListViewPrefs>>)
              : {},
        });
      });
    },
  );
}

const isLive = (row: { trashed_at: number | null }) => row.trashed_at === null;

function pinKeyAt(position: number): string {
  return `p${String(position).padStart(6, "0")}`;
}

function cleanName(name: string): string {
  return name.trim().slice(0, NAME_CAP);
}

function folderRow(
  id: string,
  name: string,
  parentId: string | null,
  createdAt: number,
): FolderRow {
  return {
    id,
    parent_id: parentId,
    name,
    sort_key: "",
    created_at: createdAt,
    modified_at: createdAt,
    trashed_at: null,
    trash_group: null,
    trashed_from: null,
    sort: null,
    view: null,
    group: null,
    parent_key: parentId ?? NO_KEY,
  };
}

/** A new `docs` row, as `createLibraryDoc` writes one. */
export function newDocRow(init: {
  id: string;
  title: string;
  folderId: string | null;
  sortKey: string;
  now: number;
  linkKey?: string;
}): DocRow {
  return {
    id: init.id,
    title: init.title,
    title_key: normalizeSearchText(init.title),
    folder_id: init.folderId,
    sort_key: init.sortKey,
    pin_key: null,
    pinned: false,
    created_at: init.now,
    modified_at: init.now,
    opened_at: init.now,
    trashed_at: null,
    trash_group: null,
    trashed_from: null,
    schema: 0,
    lineage: crypto.randomUUID(),
    size_bytes: 0,
    snippet: "",
    exported_at: null,
    md_at: null,
    link_key: init.linkKey ?? mintLinkKey(),
    kind: "doc",
    head_seq: 0,
    derived_seq: null,
    links_hash: null,
    headings_hash: null,
    stale: staleFlag(0, null),
    list_key: listKey(init.folderId, null),
  };
}

export type IdbDocumentIndexOptions = {
  /** The tab's library connection (a promise: writes wait for it). */
  library: LibraryDb | Promise<LibraryDb>;
  /** The rows to start from (`readLibraryRows`), or null to start not ready. */
  rows: LibraryRows | null;
  /**
   * Edits the title heading through a session (G4): the open tab's, the
   * writer tab's over its channel, or a headless one. Omitted (tests): the
   * snapshot alone changes.
   */
  renameTitle?: (id: string, title: string) => void;
  /** Default `BroadcastChannel`; null for none (tests). */
  channel?:
    | (Pick<BroadcastChannel, "postMessage" | "close"> & {
        onmessage: ((event: { data: unknown }) => void) | null;
      })
    | null;
  /**
   * Documents purged from the Trash, once their rows are gone: the image
   * store drops their references (image store spec §3.4).
   */
  onPurged?: (ids: readonly string[]) => void;
  /** A write failed: the index reloads the rows; the host may say so. */
  onError?: (error: unknown) => void;
  /**
   * Keeps the writes not yet stored across an unload (#484): written in
   * `pagehide`, replayed by `open`. None: an unload loses them.
   */
  journal?: IndexJournal;
  /** Default the window's `pagehide` (with a journal); tests pass a fake. */
  lifecycle?: { onPageHide(listener: () => void): () => void };
  now?: () => number;
};

/** The window's `pagehide`. */
const windowLifecycle = {
  onPageHide(listener: () => void): () => void {
    window.addEventListener("pagehide", listener);
    return () => window.removeEventListener("pagehide", listener);
  },
};

export class IdbDocumentIndex implements LibraryIndex {
  private readonly library: Promise<LibraryDb>;
  private readonly listeners = new Set<LibraryIndexListener>();
  private readonly options: IdbDocumentIndexOptions;
  private readonly now: () => number;
  private readonly channel: IdbDocumentIndexOptions["channel"];
  private readonly instance = crypto.randomUUID();

  private docs = new Map<string, DocRow>();
  private folders = new Map<string, FolderRow>();
  private tags = new Map<string, TagRow>();
  private docTags = new Map<string, Set<string>>();
  private listViews: Record<string, Partial<ListViewPrefs>> = {};
  private readonly entryCache = new WeakMap<
    DocRow,
    { tags: Set<string> | undefined; entry: DocumentEntry }
  >();
  /** Listed documents, in list order (`move`); not stored. */
  private order: string[] = [];
  private current: LibraryIndexSnapshot = {
    rev: 0,
    ready: false,
    items: [],
    folders: [],
    trashCount: 0,
    tags: [],
    listViews: {},
    trash: [],
    trashed: [],
  };
  private destroyed = false;
  private writes: Promise<void> = Promise.resolve();
  /** Writes accepted and not yet stored (the `beforeunload` guard). */
  private pending = 0;
  private pendingReload = false;
  private lastTrashedAt = 0;
  /** This tab's index writes, numbered for the commit marker. */
  private seq = 0;
  /** Writes accepted and not yet stored, in order (the unload journal). */
  private unacked: { seq: number; change: Change }[] = [];
  /** The marker counter as last stored or read by this tab. */
  private writerRev = 0;
  private stopJournal: (() => void) | null = null;

  /**
   * Opens the index over `library`: reads every row, then is ready. Other
   * tabs' writes reload it; call `destroy()` when the library closes.
   */
  static async open(
    options: Omit<IdbDocumentIndexOptions, "rows">,
  ): Promise<IdbDocumentIndex> {
    const library = await options.library;
    const replayed = options.journal
      ? await replayIndexJournal(library, options.journal)
      : null;
    const rows = await readLibraryRows(library);
    const index = new IdbDocumentIndex({ ...options, rows });
    if (replayed?.applied) {
      index.announce();
      if (replayed.purged.length > 0) options.onPurged?.(replayed.purged);
    }
    return index;
  }

  constructor(options: IdbDocumentIndexOptions) {
    this.options = options;
    this.library = Promise.resolve(options.library);
    this.now = options.now ?? Date.now;
    this.channel =
      options.channel === undefined
        ? typeof BroadcastChannel === "function"
          ? (new BroadcastChannel(LIBRARY_CHANNEL) as IndexChannel)
          : null
        : options.channel;
    if (this.channel) {
      this.channel.onmessage = (event) => {
        const data = event.data as {
          type?: unknown;
          from?: unknown;
          changes?: unknown;
        } | null;
        if (!data || data.from === this.instance) return;
        if (data.type === "index-changed") this.reload();
        // A writer's append: patch the entries, never re-read the library.
        else if (data.type === "content-changed" && Array.isArray(data.changes))
          this.applyContent(data.changes.filter(isContentChange));
      };
    }
    if (options.rows) this.adopt(options.rows, "load");
    const journal = options.journal;
    if (journal) {
      const lifecycle =
        options.lifecycle ??
        (typeof window === "undefined" ? null : windowLifecycle);
      this.stopJournal =
        lifecycle?.onPageHide(() => this.journalUnsaved(journal)) ?? null;
    }
  }

  /**
   * `pagehide`: the writes not yet stored, synchronously, since the
   * transactions in flight die with the page (#484).
   */
  private journalUnsaved(journal: IndexJournal): void {
    if (this.destroyed || this.unacked.length === 0) return;
    const entry: IndexJournalData = {
      v: INDEX_JOURNAL_VERSION,
      base: this.writerRev,
      changes: this.unacked.map(({ seq, change }) => ({
        seq,
        change: changeToJson(change),
      })),
    };
    journal.write(this.instance, entry);
  }

  // ---- reading -------------------------------------------------------

  snapshot(): LibraryIndexSnapshot {
    return this.current;
  }

  subscribe(listener: LibraryIndexListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Makes an index created with `rows: null` ready from these rows. */
  load(rows: LibraryRows): void {
    this.adopt(rows, "load");
  }

  /**
   * Reads the rows again once this tab's writes are done (another tab
   * wrote, a document's title or snippet changed, bfcache, visible).
   */
  reload(): void {
    if (this.destroyed || this.pendingReload) return;
    this.pendingReload = true;
    void this.writes
      .then(() => this.library)
      .then((library) => readLibraryRows(library))
      .then(
        (rows) => {
          this.pendingReload = false;
          if (!this.destroyed) this.adopt(rows, "change");
        },
        () => {
          this.pendingReload = false;
        },
      );
  }

  /**
   * Patches a listed document from an append this tab's store just made
   * (title and snippet as stored), and sends the change to the other tabs
   * when the title or snippet moved. Typing never re-reads the library.
   */
  noteContentChange(change: ContentChange): void {
    const stored: ContentChange = {
      id: change.id,
      modifiedAt: change.modifiedAt,
      ...(change.title !== undefined
        ? { title: change.title.slice(0, MAX_TITLE_LENGTH) }
        : {}),
      ...(change.snippet !== undefined
        ? { snippet: change.snippet.slice(0, MAX_SNIPPET_LENGTH) }
        : {}),
    };
    if (!this.applyContent([stored])) return;
    try {
      this.channel?.postMessage({
        type: "content-changed",
        from: this.instance,
        changes: [stored],
      });
    } catch {
      // Other tabs catch up on visibility.
    }
  }

  /**
   * Applies content changes to the rows in memory. Publishes, and returns
   * true, only when a title or snippet changed; a modified time alone is
   * kept quietly and shows with the next change (§2.2, accepted lag).
   */
  private applyContent(changes: readonly ContentChange[]): boolean {
    if (this.destroyed) return false;
    let changed = false;
    for (const change of changes) {
      const row = this.docs.get(change.id);
      if (!row) continue;
      const title = change.title ?? row.title;
      const snippet = change.snippet ?? row.snippet;
      const modified = Math.max(row.modified_at, change.modifiedAt);
      const moved = title !== row.title || snippet !== row.snippet;
      if (!moved && modified === row.modified_at) continue;
      this.docs.set(change.id, {
        ...row,
        title,
        title_key: moved ? normalizeSearchText(title) : row.title_key,
        snippet,
        modified_at: modified,
      });
      if (moved) changed = true;
    }
    if (changed) this.publish("change");
    return changed;
  }

  /** Resolves once every write accepted so far is stored. */
  settled(): Promise<void> {
    return this.writes;
  }

  /** True while a write is accepted and not yet stored. */
  get hasPendingWrites(): boolean {
    return this.pending > 0;
  }

  // ---- documents -----------------------------------------------------

  create(init?: {
    id?: string;
    title?: string;
    folderId?: string | null;
  }): DocumentEntry | null {
    if (!this.writable()) return null;
    // Any row, trashed ones included, keeps its id.
    if (
      init?.id !== undefined &&
      (!isNewDocumentId(init.id) || this.docs.has(init.id))
    )
      return null;
    const folderId = init?.folderId ?? null;
    if (folderId !== null && !this.liveFolder(folderId)) return null;
    const row = newDocRow({
      id: init?.id ?? crypto.randomUUID(),
      title: init?.title ?? "",
      folderId,
      sortKey: appendedManualKey(this.siblingEntries(folderId)) ?? "",
      now: this.now(),
    });
    this.docs.set(row.id, row);
    this.order.push(row.id);
    this.commit({ newDocs: [row] });
    return this.entry(row);
  }

  /**
   * A document's frozen lineage (`docs.lineage`), trashed ones included,
   * or null when there is no such row. It keys this browser's comment
   * author id in the document (comments design §6.1, SEC-002). Read from
   * the rows held here: a new document's row is saved after it opens.
   */
  lineageOf(id: string): string | null {
    return this.docs.get(id)?.lineage ?? null;
  }

  rename(id: string, title: string): void {
    const row = this.docs.get(id);
    if (!this.writable() || !row || !isLive(row) || row.title === title) return;
    this.docs.set(id, { ...row, title, title_key: normalizeSearchText(title) });
    this.publish("change");
    this.options.renameTitle?.(id, title);
  }

  move(id: string, toIndex: number): void {
    if (!this.writable()) return;
    const listed = this.listedIds();
    const from = listed.indexOf(id);
    const to = Math.min(Math.max(toIndex, 0), listed.length - 1);
    if (from < 0 || from === to) return;
    listed.splice(to, 0, ...listed.splice(from, 1));
    this.order = listed;
    this.publish("change");
  }

  async trash(ids: readonly string[]): Promise<TrashResult> {
    await Promise.resolve();
    if (!this.writable()) return { trashed: [], failed: [...ids] };
    const listed = this.listedIds();
    const trashed: RestorableEntry[] = [];
    const failed: string[] = [];
    const docs = new Map<string, DocPatch>();
    const trashedAt = this.trashTime();
    for (const id of ids) {
      const row = this.docs.get(id);
      if (!row || !isLive(row)) {
        failed.push(id);
        continue;
      }
      trashed.push({
        id,
        title: this.entry(row).title,
        index: listed.indexOf(id),
      });
      docs.set(id, {
        trashed_at: trashedAt,
        trash_group: crypto.randomUUID(),
        trashed_from: row.folder_id,
      });
    }
    if (docs.size > 0) this.commit({ docs });
    return { trashed, failed };
  }

  async restore(
    entries: readonly RestorableEntry[],
  ): Promise<Record<string, RestoreResult> | null> {
    await Promise.resolve();
    if (!this.writable() || entries.length === 0) return null;
    const results: Record<string, RestoreResult> = {};
    const docs = new Map<string, DocPatch>();
    const ordered = [...entries].sort(
      (a, b) => (a.index ?? Infinity) - (b.index ?? Infinity),
    );
    for (const entry of ordered) {
      const row = this.docs.get(entry.id);
      if (!row) {
        results[entry.id] = "gone";
        continue;
      }
      if (isLive(row)) {
        results[entry.id] = "not_closed";
        continue;
      }
      const home =
        row.folder_id !== null && this.liveFolder(row.folder_id)
          ? row.folder_id
          : null;
      const patch: DocPatch = {
        trashed_at: null,
        trash_group: null,
        trashed_from: null,
        folder_id: home,
      };
      if (home !== row.folder_id)
        patch.sort_key = appendedManualKey(this.siblingEntries(home)) ?? "";
      this.applyDoc(entry.id, patch);
      docs.set(entry.id, patch);
      const listed = this.listedIds().filter((id) => id !== entry.id);
      const at = Math.min(entry.index ?? listed.length, listed.length);
      listed.splice(at, 0, entry.id);
      this.order = listed;
      results[entry.id] = "restored";
    }
    if (docs.size > 0) this.commit({ docs });
    return results;
  }

  markOpened(id: string): void {
    this.patchDoc(id, { opened_at: this.now() }, true);
  }

  // ---- folders -------------------------------------------------------

  createFolder(init: {
    name: string;
    parentId?: string | null;
  }): FolderEntry | null {
    if (!this.writable()) return null;
    const name = cleanName(init.name);
    const parentId = init.parentId ?? null;
    if (!name || !canCreateFolderIn(indexFolders(this.liveFolders()), parentId))
      return null;
    const row = folderRow(crypto.randomUUID(), name, parentId, this.now());
    this.folders.set(row.id, row);
    this.commit({ folders: [row] });
    return this.folderEntry(row);
  }

  renameFolder(id: string, name: string): void {
    const clean = cleanName(name);
    const row = this.folders.get(id);
    if (!this.writable() || !clean || !row || !isLive(row)) return;
    if (row.name === clean) return;
    const next = { ...row, name: clean, modified_at: this.now() };
    this.folders.set(id, next);
    this.commit({ folders: [next] });
  }

  moveItems(
    items: readonly LibraryItemRef[],
    folderId: string | null,
  ): MoveResult {
    if (!this.writable()) return { ok: false, reason: "not_ready" };
    const refusal = checkMove(
      indexFolders(this.liveFolders()),
      items,
      folderId,
    );
    if (refusal) return { ok: false, reason: refusal };
    const from: Record<string, string | null> = {};
    for (const item of items) {
      const row =
        item.kind === "doc"
          ? this.docs.get(item.id)
          : this.folders.get(item.id);
      if (!row || !isLive(row)) return { ok: false, reason: "not_found" };
      from[`${item.kind}:${item.id}`] =
        item.kind === "doc"
          ? (row as DocRow).folder_id
          : (row as FolderRow).parent_id;
    }
    const docs = new Map<string, DocPatch>();
    const folders: FolderRow[] = [];
    const joined = this.siblingEntries(folderId);
    for (const item of items) {
      if (item.kind === "doc") {
        const row = this.docs.get(item.id) as DocRow;
        if (row.folder_id === folderId) continue;
        const patch: DocPatch = {
          folder_id: folderId,
          sort_key: appendedManualKey(joined) ?? "",
        };
        this.applyDoc(item.id, patch);
        joined.push(this.entry(this.docs.get(item.id) as DocRow));
        docs.set(item.id, patch);
      } else {
        const row = this.folders.get(item.id) as FolderRow;
        if (row.parent_id === folderId) continue;
        const next = {
          ...row,
          parent_id: folderId,
          parent_key: folderId ?? NO_KEY,
        };
        this.folders.set(item.id, next);
        folders.push(next);
      }
    }
    if (docs.size > 0 || folders.length > 0) this.commit({ docs, folders });
    return { ok: true, from };
  }

  async trashFolder(id: string): Promise<TrashedFolder | null> {
    await Promise.resolve();
    const root = this.folders.get(id);
    if (!this.writable() || !root || !isLive(root)) return null;
    const subtree = this.liveSubtree(id);
    const trashedAt = this.trashTime();
    const trashGroup = crypto.randomUUID();
    const folders: FolderRow[] = [];
    for (const folderId of subtree) {
      const row = this.folders.get(folderId) as FolderRow;
      const next: FolderRow = {
        ...row,
        trashed_at: trashedAt,
        trash_group: trashGroup,
        trashed_from: folderId === id ? row.parent_id : row.trashed_from,
      };
      this.folders.set(folderId, next);
      folders.push(next);
    }
    const docs = new Map<string, DocPatch>();
    for (const row of this.docs.values()) {
      if (!isLive(row) || row.folder_id === null || !subtree.has(row.folder_id))
        continue;
      docs.set(row.id, {
        trashed_at: trashedAt,
        trash_group: trashGroup,
        trashed_from: row.folder_id,
      });
    }
    this.commit({ folders, docs });
    return {
      id,
      name: root.name,
      parentId: root.parent_id,
      docCount: docs.size,
      trashGroup,
    };
  }

  async restoreFolder(id: string): Promise<FolderRestoreResult | null> {
    await Promise.resolve();
    if (!this.writable()) return null;
    const root = this.folders.get(id);
    const group = root?.trash_group;
    if (!root || isLive(root) || !group) return "gone";
    const parentKept =
      root.parent_id === null || this.liveFolder(root.parent_id);
    const folders: FolderRow[] = [];
    for (const row of this.folders.values()) {
      if (row.trash_group !== group) continue;
      const toRoot = row.id === id && !parentKept;
      const next: FolderRow = {
        ...row,
        trashed_at: null,
        trash_group: null,
        trashed_from: null,
        parent_id: toRoot ? null : row.parent_id,
        parent_key: toRoot ? NO_KEY : row.parent_key,
      };
      folders.push(next);
    }
    for (const row of folders) this.folders.set(row.id, row);
    const docs = new Map<string, DocPatch>();
    for (const row of this.docs.values()) {
      if (row.trash_group !== group) continue;
      docs.set(row.id, {
        trashed_at: null,
        trash_group: null,
        trashed_from: null,
      });
    }
    this.commit({ folders, docs });
    return parentKept ? "restored" : "restored_to_root";
  }

  // ---- pins, lists, Manual order -------------------------------------

  pin(id: string): void {
    const row = this.docs.get(id);
    if (!row || row.pin_key !== null) return;
    let last = 0;
    for (const other of this.docs.values()) {
      if (other.pin_key) last = Math.max(last, Number(other.pin_key.slice(1)));
    }
    this.patchDoc(id, { pin_key: pinKeyAt(last + 1), pinned: true });
  }

  unpin(id: string): void {
    const row = this.docs.get(id);
    if (!row || row.pin_key === null) return;
    this.patchDoc(id, { pin_key: null, pinned: false });
  }

  movePin(id: string, toIndex: number): void {
    if (!this.writable()) return;
    const order = [...this.docs.values()]
      .filter((row) => isLive(row) && row.pin_key !== null)
      .sort((a, b) => ((a.pin_key ?? "") < (b.pin_key ?? "") ? -1 : 1))
      .map((row) => row.id);
    const from = order.indexOf(id);
    const to = Math.min(Math.max(toIndex, 0), order.length - 1);
    if (from < 0 || from === to) return;
    order.splice(to, 0, ...order.splice(from, 1));
    const docs = new Map<string, DocPatch>();
    order.forEach((pinId, at) => {
      const patch = { pin_key: pinKeyAt(at + 1) };
      this.applyDoc(pinId, patch);
      docs.set(pinId, patch);
    });
    this.commit({ docs });
  }

  setListView(place: string, prefs: Partial<ListViewPrefs>): void {
    if (!this.writable()) return;
    const clean = cleanListViewPrefs(prefs);
    if (Object.keys(clean).length === 0) return;
    this.listViews = {
      ...this.listViews,
      [place]: { ...this.listViews[place], ...clean },
    };
    this.commit({ listViews: this.listViews });
  }

  moveInFolder(id: string, toIndex: number): void {
    const row = this.docs.get(id);
    if (!this.writable() || !row || !isLive(row)) return;
    const order = this.siblingEntries(row.folder_id)
      .sort(compareManual)
      .map((entry) => entry.id);
    const from = order.indexOf(id);
    const to = Math.min(Math.max(toIndex, 0), order.length - 1);
    if (from === to) return;
    order.splice(to, 0, ...order.splice(from, 1));
    const docs = new Map<string, DocPatch>();
    for (const [docId, key] of renumberManual(order)) {
      const patch = { sort_key: key };
      this.applyDoc(docId, patch);
      docs.set(docId, patch);
    }
    this.commit({ docs });
  }

  // ---- tags ----------------------------------------------------------

  createTag(name: string): TagEntry | null {
    if (!this.writable()) return null;
    const clean = cleanTagName(name);
    if (!clean) return null;
    const existing = findTagByName(this.tagEntries(), clean);
    if (existing) return existing;
    const row: TagRow = {
      id: crypto.randomUUID(),
      name: clean,
      name_key: tagNameKey(clean),
      color: null,
    };
    this.tags.set(row.id, row);
    this.commit({ tags: [row] });
    return this.tagEntry(row);
  }

  addTag(docId: string, tagId: string): boolean {
    const row = this.docs.get(docId);
    if (!this.writable() || !this.tags.has(tagId) || !row || !isLive(row))
      return false;
    const own = this.docTags.get(docId) ?? new Set<string>();
    if (own.has(tagId)) return true;
    if (own.size >= MAX_TAGS_PER_DOC) return false;
    this.docTags.set(docId, new Set([...own, tagId]));
    this.commit({ addDocTags: [{ doc_id: docId, tag_id: tagId }] });
    return true;
  }

  removeTag(docId: string, tagId: string): void {
    const own = this.docTags.get(docId);
    if (!this.writable() || !own?.has(tagId)) return;
    const next = new Set(own);
    next.delete(tagId);
    this.docTags.set(docId, next);
    this.commit({ dropDocTags: [{ doc_id: docId, tag_id: tagId }] });
  }

  renameTag(id: string, name: string): TagRenameResult {
    if (!this.writable()) return { ok: false, reason: "not_ready" };
    const row = this.tags.get(id);
    if (!row) return { ok: false, reason: "not_found" };
    const clean = cleanTagName(name);
    if (!clean) return { ok: false, reason: "invalid" };
    const taken = findTagByName(this.tagEntries(), clean);
    if (taken && taken.id !== id)
      return { ok: false, reason: "exists", tagId: taken.id };
    if (row.name !== clean) {
      const next = { ...row, name: clean, name_key: tagNameKey(clean) };
      this.tags.set(id, next);
      this.commit({ tags: [next] });
    }
    return { ok: true };
  }

  mergeTags(fromId: string, intoId: string): boolean {
    if (!this.writable() || fromId === intoId) return false;
    if (!this.tags.has(fromId) || !this.tags.has(intoId)) return false;
    this.tags.delete(fromId);
    const addDocTags: DocTagRow[] = [];
    const dropDocTags: DocTagRow[] = [];
    for (const [docId, own] of this.docTags) {
      if (!own.has(fromId)) continue;
      const next = new Set(own);
      next.delete(fromId);
      dropDocTags.push({ doc_id: docId, tag_id: fromId });
      if (!next.has(intoId)) {
        next.add(intoId);
        addDocTags.push({ doc_id: docId, tag_id: intoId });
      }
      this.docTags.set(docId, next);
    }
    // Drop the links before the tag, and add the new ones last.
    this.commit({ dropDocTags, dropTags: [fromId], addDocTags });
    return true;
  }

  /**
   * Empties the Trash for good (§4.1): as this browser's maintenance tab,
   * and only documents no tab has open (each one's lock is free). Skipped
   * documents stay in the Trash, and so do trashed folders while any are
   * skipped. Without Web Locks there is no maintenance tab: only a person
   * empties the Trash (`locks` null purges everything, §4.3).
   */
  async emptyTrash(
    locks: LocksLike | null,
  ): Promise<{ purged: string[]; skipped: string[] }> {
    const candidates = [...this.docs.values()]
      .filter((row) => !isLive(row))
      .map((row) => row.id);
    if (!this.writable()) return { purged: [], skipped: candidates };
    if (!locks) {
      this.purgeTrash();
      await this.settled();
      return { purged: candidates, skipped: [] };
    }
    const run = await withMaintenance(locks, async () => {
      const held: HeldLock[] = [];
      const purged: string[] = [];
      const skipped: string[] = [];
      try {
        for (const id of candidates) {
          const lock = await tryLock(locks, docLockName(id));
          if (lock) {
            held.push(lock);
            purged.push(id);
          } else skipped.push(id);
        }
        this.purgeTrash(new Set(purged), skipped.length === 0);
        await this.settled();
      } finally {
        for (const lock of held) lock.release();
      }
      return { purged, skipped };
    });
    return run.ran ? run.value : { purged: [], skipped: candidates };
  }

  /**
   * Deletes from the Trash for good: documents with every row they own,
   * and trashed folders. `emptyTrash` is the safe entry point (locks);
   * `ids` limits it to those documents, and `folders` (default: when no
   * `ids`) takes the trashed folders too.
   */
  purgeTrash(ids?: ReadonlySet<string>, folders = ids === undefined): void {
    if (!this.writable()) return;
    const dropDocs = [...this.docs.values()]
      .filter((row) => !isLive(row) && (!ids || ids.has(row.id)))
      .map((row) => row.id);
    const dropFolders = folders
      ? [...this.folders.values()]
          .filter((row) => !isLive(row))
          .map((row) => row.id)
      : [];
    if (dropDocs.length === 0 && dropFolders.length === 0) return;
    for (const id of dropDocs) {
      this.docs.delete(id);
      this.docTags.delete(id);
    }
    for (const id of dropFolders) this.folders.delete(id);
    this.order = this.order.filter((id) => this.docs.has(id));
    const stored = this.commit({ dropDocs, dropFolders });
    const onPurged = this.options.onPurged;
    // Only once the rows are really gone: a failed purge reloads them.
    if (dropDocs.length > 0 && onPurged) {
      void stored.then((ok) => {
        if (ok) onPurged(dropDocs);
      });
    }
  }

  destroy(): void {
    this.stopJournal?.();
    this.stopJournal = null;
    this.destroyed = true;
    this.listeners.clear();
    if (this.channel) {
      this.channel.onmessage = null;
      this.channel.close();
    }
  }

  // ---- internals -----------------------------------------------------

  private writable(): boolean {
    return this.current.ready && !this.destroyed;
  }

  private trashTime(): number {
    this.lastTrashedAt = Math.max(this.now(), this.lastTrashedAt + 1);
    return this.lastTrashedAt;
  }

  private liveFolder(id: string): boolean {
    const row = this.folders.get(id);
    return row !== undefined && isLive(row);
  }

  private liveFolders(): FolderEntry[] {
    return [...this.folders.values()]
      .filter(isLive)
      .map((row) => this.folderEntry(row));
  }

  private liveSubtree(id: string): Set<string> {
    const subtree = new Set([id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const row of this.folders.values()) {
        if (
          isLive(row) &&
          row.parent_id !== null &&
          subtree.has(row.parent_id) &&
          !subtree.has(row.id)
        ) {
          subtree.add(row.id);
          grew = true;
        }
      }
    }
    return subtree;
  }

  /** Listed document ids in list order. */
  private listedIds(): string[] {
    return this.order.filter((id) => {
      const row = this.docs.get(id);
      return row !== undefined && isLive(row);
    });
  }

  private siblingEntries(folderId: string | null): DocumentEntry[] {
    return [...this.docs.values()]
      .filter((row) => isLive(row) && row.folder_id === folderId)
      .map((row) => this.entry(row));
  }

  private applyDoc(id: string, patch: DocPatch): void {
    const row = this.docs.get(id);
    if (!row) return;
    const next = { ...row, ...patch };
    next.list_key = listKey(next.folder_id, next.trashed_at);
    this.docs.set(id, next);
  }

  private patchDoc(id: string, patch: DocPatch, relaxed = false): void {
    const row = this.docs.get(id);
    if (!this.writable() || !row || !isLive(row)) return;
    this.applyDoc(id, patch);
    this.commit({ docs: new Map([[id, patch]]), relaxed });
  }

  /**
   * Publishes the change now and stores it next, in order. Resolves true
   * once stored, false when the write failed (the rows are then re-read).
   */
  private commit(change: Change): Promise<boolean> {
    for (const [id, patch] of change.docs ?? []) this.applyDoc(id, patch);
    this.publish("change");
    this.pending++;
    const queued = { seq: ++this.seq, change };
    this.unacked.push(queued);
    const done = () => {
      this.unacked = this.unacked.filter((entry) => entry !== queued);
    };
    const stored = this.writes
      .then(() => this.write(change, queued.seq))
      .then(
        (rev) => {
          done();
          this.writerRev = Math.max(this.writerRev, rev);
          this.announce();
          return true;
        },
        (error: unknown) => {
          // Not stored, and not journaled: the rows are re-read.
          done();
          this.options.onError?.(error);
          // Show what is stored, not what failed to be.
          this.reload();
          return false;
        },
      )
      .finally(() => {
        this.pending--;
      });
    this.writes = stored.then(() => {});
    return stored;
  }

  private announce(): void {
    try {
      this.channel?.postMessage({ type: "index-changed", from: this.instance });
    } catch {
      // A closed channel: other tabs reload on visibility anyway.
    }
  }

  /** Stores `change` with the commit marker; resolves with its counter. */
  private async write(change: Change, seq: number): Promise<number> {
    const library = await this.library;
    return library.run<number>(
      storesFor([change]),
      "readwrite",
      change.relaxed ? "relaxed" : "strict",
      (tx, control) => {
        writeChange(tx, library, change, control.guard);
        markWriter(tx, this.instance, seq, control);
      },
    );
  }

  private adopt(rows: LibraryRows, type: "load" | "change"): void {
    this.docs = new Map(rows.docs.map((row) => [row.id, row]));
    this.folders = new Map(rows.folders.map((row) => [row.id, row]));
    this.tags = new Map(rows.tags.map((row) => [row.id, row]));
    this.docTags = new Map();
    for (const { doc_id, tag_id } of rows.docTags) {
      const own = this.docTags.get(doc_id) ?? new Set<string>();
      own.add(tag_id);
      this.docTags.set(doc_id, own);
    }
    this.listViews = rows.listViews;
    this.writerRev = Math.max(this.writerRev, rows.writer?.rev ?? 0);
    // Keep the order this tab knows; new documents follow, oldest first.
    const known = new Set(this.order);
    const fresh = rows.docs
      .filter((row) => !known.has(row.id))
      .sort((a, b) => a.created_at - b.created_at)
      .map((row) => row.id);
    this.order = [...this.order.filter((id) => this.docs.has(id)), ...fresh];
    for (const row of this.docs.values()) {
      if (row.trashed_at !== null)
        this.lastTrashedAt = Math.max(this.lastTrashedAt, row.trashed_at);
    }
    this.publish(type);
  }

  private entry(row: DocRow): DocumentEntry {
    const tagIds = this.docTags.get(row.id);
    // Rows and tag sets are replaced, never changed: an unchanged pair
    // keeps its entry, so publishing after one edit stays cheap and lists
    // keep their row objects.
    const cached = this.entryCache.get(row);
    if (cached && cached.tags === tagIds) return cached.entry;
    const entry = this.buildEntry(row, tagIds);
    this.entryCache.set(row, { tags: tagIds, entry });
    return entry;
  }

  private buildEntry(
    row: DocRow,
    tagIds: Set<string> | undefined,
  ): DocumentEntry {
    return {
      id: row.id,
      title: row.title || UNTITLED,
      createdAt: row.created_at,
      ...(row.folder_id !== null ? { folderId: row.folder_id } : {}),
      ...(row.pin_key !== null ? { pinKey: row.pin_key } : {}),
      ...(row.opened_at !== null ? { openedAt: row.opened_at } : {}),
      linkKey: row.link_key,
      modifiedAt: row.modified_at,
      ...(row.snippet ? { snippet: row.snippet } : {}),
      ...(tagIds && tagIds.size > 0 ? { tagIds: [...tagIds] } : {}),
      ...(row.sort_key ? { sortKey: row.sort_key } : {}),
    };
  }

  private folderEntry(row: FolderRow): FolderEntry {
    return {
      id: row.id,
      name: row.name,
      parentId: row.parent_id,
      createdAt: row.created_at,
    };
  }

  private tagEntry(row: TagRow): TagEntry {
    return { id: row.id, name: row.name, color: row.color };
  }

  private tagEntries(): TagEntry[] {
    return [...this.tags.values()].map((row) => this.tagEntry(row));
  }

  private trashList(): TrashedItem[] {
    const folderGroups = new Map<string, FolderRow[]>();
    for (const row of this.folders.values()) {
      if (isLive(row) || !row.trash_group) continue;
      const group = folderGroups.get(row.trash_group) ?? [];
      group.push(row);
      folderGroups.set(row.trash_group, group);
    }
    const docCounts = new Map<string, number>();
    const list: TrashedItem[] = [];
    for (const row of this.docs.values()) {
      if (isLive(row)) continue;
      const group = row.trash_group ?? "";
      if (folderGroups.has(group)) {
        docCounts.set(group, (docCounts.get(group) ?? 0) + 1);
        continue;
      }
      list.push({
        kind: "doc",
        id: row.id,
        title: row.title || UNTITLED,
        trashedAt: row.trashed_at as number,
        folderId: row.folder_id,
      });
    }
    for (const [group, rows] of folderGroups) {
      const ids = new Set(rows.map((row) => row.id));
      // The group's root: the folder whose parent isn't in the group.
      const root =
        rows.find((row) => row.parent_id === null || !ids.has(row.parent_id)) ??
        rows[0];
      list.push({
        kind: "folder",
        id: root.id,
        name: root.name,
        trashedAt: root.trashed_at as number,
        parentId: root.parent_id,
        docCount: docCounts.get(group) ?? 0,
        trashGroup: group,
      });
    }
    return list.sort((a, b) => b.trashedAt - a.trashedAt);
  }

  private publish(type: "load" | "change"): void {
    const trashed = [...this.docs.values()].filter((row) => !isLive(row));
    this.current = {
      rev: this.current.rev + 1,
      ready: true,
      items: this.listedIds().map((id) =>
        this.entry(this.docs.get(id) as DocRow),
      ),
      folders: this.liveFolders(),
      trashCount: trashed.length,
      tags: this.tagEntries(),
      listViews: this.listViews,
      trash: this.trashList(),
      trashed: trashed.map((row) => this.entry(row)),
    };
    const snapshot = this.current;
    for (const listener of [...this.listeners]) listener(type, snapshot);
  }
}

// ---- writing and the unload journal (#484) --------------------------------

type Guard = TransactionControl<unknown>["guard"];

/** Every store `changes` write, with `meta` (rev and marker). */
function storesFor(changes: readonly Change[]): StoreName[] {
  const stores = new Set<StoreName>([STORES.meta]);
  for (const change of changes) {
    if (change.newDocs?.length || change.docs?.size) stores.add(STORES.docs);
    if (change.folders?.length || change.dropFolders?.length)
      stores.add(STORES.folders);
    if (change.dropDocs?.length) {
      for (const store of PURGED_STORES) stores.add(store);
    }
    if (change.tags?.length || change.dropTags?.length) stores.add(STORES.tags);
    if (change.addDocTags?.length || change.dropDocTags?.length)
      stores.add(STORES.docTags);
  }
  return [...stores];
}

/** Issues `change`'s requests in `tx` (which covers `storesFor` it). */
function writeChange(
  tx: IDBTransaction,
  library: LibraryDb,
  change: Change,
  guard: Guard,
): void {
  const names = tx.objectStoreNames;
  const docs = names.contains(STORES.docs) ? tx.objectStore(STORES.docs) : null;
  for (const row of change.newDocs ?? []) docs?.add(row);
  for (const [id, patch] of change.docs ?? []) {
    const request = docs?.get(id);
    if (!request) continue;
    // The stored row: its content columns are the store's (G4).
    request.onsuccess = guard(() => {
      const stored = request.result as DocRow | undefined;
      if (!stored) return;
      const next = { ...stored, ...patch };
      next.list_key = listKey(next.folder_id, next.trashed_at);
      docs?.put(next);
    });
  }
  if (change.folders?.length || change.dropFolders?.length) {
    const folders = tx.objectStore(STORES.folders);
    for (const row of change.folders ?? []) folders.put(row);
    for (const id of change.dropFolders ?? []) folders.delete(id);
  }
  if (change.addDocTags?.length || change.dropDocTags?.length) {
    const docTags = tx.objectStore(STORES.docTags);
    for (const row of change.dropDocTags ?? [])
      docTags.delete([row.doc_id, row.tag_id]);
    for (const row of change.addDocTags ?? []) docTags.put(row);
  }
  if (change.tags?.length || change.dropTags?.length) {
    const tags = tx.objectStore(STORES.tags);
    for (const id of change.dropTags ?? []) tags.delete(id);
    for (const row of change.tags ?? []) tags.put(row);
  }
  if (change.listViews) {
    tx.objectStore(STORES.meta).put({
      key: LIST_VIEWS_KEY,
      value: change.listViews,
    });
  }
  for (const id of change.dropDocs ?? []) {
    docs?.delete(id);
    tx.objectStore(STORES.snapshots).delete(id);
    tx.objectStore(STORES.docView).delete(id);
    tx.objectStore(STORES.md).delete(id);
    const updates = tx.objectStore(STORES.updates).index("by_doc");
    const rows = updates.getAllKeys(library.docRange(id));
    rows.onsuccess = guard(() => {
      const store = tx.objectStore(STORES.updates);
      for (const key of rows.result) store.delete(key);
    });
    // Every row a document owns goes with it (`[doc_id, …]` keys).
    const owned = library.docKeysRange(id);
    tx.objectStore(STORES.docTags).delete(owned);
    tx.objectStore(STORES.links).delete(owned);
    tx.objectStore(STORES.headings).delete(owned);
    tx.objectStore(STORES.docBlobs).delete(owned);
    tx.objectStore(STORES.importSources).delete(id);
    tx.objectStore(STORES.remotes).delete(id);
  }
  bumpRev(tx);
}

/** Moves the commit marker to `tab`'s write `seq`; `done`s the counter. */
function markWriter(
  tx: IDBTransaction,
  tab: string,
  seq: number,
  control: { done(value: number): void; guard: Guard },
): void {
  const meta = tx.objectStore(STORES.meta);
  const request = meta.get(INDEX_WRITER_KEY);
  request.onsuccess = control.guard(() => {
    const current = (request.result as MetaRow | undefined)?.value;
    const rev = (isWriterMark(current) ? current.rev : 0) + 1;
    meta.put({
      key: INDEX_WRITER_KEY,
      value: { rev, tab, seq } satisfies IndexWriterMark,
    });
    control.done(rev);
  });
}

/**
 * The shape of the journaled changes. Bump it whenever `Change` changes:
 * an entry of another version (a tab on older code) is dropped unread,
 * never misapplied.
 */
const INDEX_JOURNAL_VERSION = 1;

/** One tab's journal entry: its marker counter, then its changes. */
type IndexJournalData = {
  v: typeof INDEX_JOURNAL_VERSION;
  /** The marker counter before the first change (as the tab knew it). */
  base: number;
  changes: { seq: number; change: ChangeJson }[];
};

/** A `Change` as JSON (its `docs` map as entries). */
type ChangeJson = Omit<Change, "docs"> & { docs?: [string, DocPatch][] };

function changeToJson(change: Change): ChangeJson {
  const { docs, ...rest } = change;
  return docs ? { ...rest, docs: [...docs] } : rest;
}

function changeFromJson(json: ChangeJson): Change {
  const { docs, ...rest } = json;
  return docs ? { ...rest, docs: new Map(docs) } : rest;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isDocPatchEntry = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 2 &&
  isString(value[0]) &&
  isRecord(value[1]);
/** Absent, or an array whose every item passes `item`. */
const optionalArray = (value: unknown, item: (v: unknown) => boolean) =>
  value === undefined || (Array.isArray(value) && value.every(item));

/**
 * Whether `value` has `ChangeJson`'s shape, field by field: a corrupt or
 * hand-edited entry is refused here, and a row IndexedDB still rejects
 * aborts its transaction (`guard`).
 */
function isChangeJson(value: unknown): value is ChangeJson {
  return (
    isRecord(value) &&
    optionalArray(value.newDocs, isRecord) &&
    optionalArray(value.docs, isDocPatchEntry) &&
    optionalArray(value.folders, isRecord) &&
    optionalArray(value.tags, isRecord) &&
    optionalArray(value.dropTags, isString) &&
    optionalArray(value.addDocTags, isRecord) &&
    optionalArray(value.dropDocTags, isRecord) &&
    optionalArray(value.dropDocs, isString) &&
    optionalArray(value.dropFolders, isString) &&
    (value.listViews === undefined || isRecord(value.listViews)) &&
    (value.relaxed === undefined || typeof value.relaxed === "boolean")
  );
}

function isJournalData(value: unknown): value is IndexJournalData {
  return (
    isRecord(value) &&
    value.v === INDEX_JOURNAL_VERSION &&
    typeof value.base === "number" &&
    Array.isArray(value.changes) &&
    value.changes.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.seq === "number" &&
        isChangeJson(entry.change),
    )
  );
}

/**
 * Which of a dead tab's changes to apply, given the stored marker: all
 * when nothing committed since its base (the counter is unchanged), those
 * after its last committed write when that tab still wrote last, none
 * when another tab wrote since (that newer state wins).
 */
function pendingChanges(
  data: IndexJournalData,
  tab: string,
  mark: IndexWriterMark | null,
): IndexJournalData["changes"] {
  if ((mark?.rev ?? 0) === data.base) return data.changes;
  if (mark?.tab === tab)
    return data.changes.filter((entry) => entry.seq > mark.seq);
  return [];
}

/**
 * Applies one journaled tab's writes that never committed, in one
 * transaction. Resolves with the purged documents' ids when it applied
 * anything, null when the entry is unreadable or nothing was due.
 */
async function replayEntry(
  library: LibraryDb,
  entry: IndexJournalEntry,
): Promise<string[] | null> {
  if (!isJournalData(entry.data)) return null;
  const data = entry.data;
  const changes = data.changes.map(({ seq, change }) => ({
    seq,
    change: changeFromJson(change),
  }));
  return library.run<string[] | null>(
    storesFor(changes.map(({ change }) => change)),
    "readwrite",
    "strict",
    (tx, { done, guard }) => {
      const meta = tx.objectStore(STORES.meta);
      const request = meta.get(INDEX_WRITER_KEY);
      request.onsuccess = guard(() => {
        const value = (request.result as MetaRow | undefined)?.value;
        const mark = isWriterMark(value) ? value : null;
        const seqs = new Set(
          pendingChanges(data, entry.tab, mark).map(({ seq }) => seq),
        );
        const due = changes.filter(({ seq }) => seqs.has(seq));
        const last = due.at(-1);
        if (!last) {
          done(null);
          return;
        }
        for (const { change } of due) writeChange(tx, library, change, guard);
        // As the dead tab's last write: a second replay of this entry
        // (another tab opening at once) applies nothing.
        meta.put({
          key: INDEX_WRITER_KEY,
          value: {
            rev: (mark?.rev ?? 0) + 1,
            tab: entry.tab,
            seq: last.seq,
          } satisfies IndexWriterMark,
        });
        done(due.flatMap(({ change }) => change.dropDocs ?? []));
      });
    },
  );
}

/**
 * Replays every journaled tab's writes that never committed, one entry
 * per transaction, before the index reads the rows (#484). Every entry is
 * removed once tried, whether it applied, had nothing due, was unreadable
 * or failed: a bad entry never stops the library from opening.
 */
export async function replayIndexJournal(
  library: LibraryDb,
  journal: IndexJournal,
): Promise<{ applied: boolean; purged: string[] }> {
  let applied = false;
  const purged: string[] = [];
  if (library.readOnly) return { applied, purged };
  for (const entry of journal.readAll()) {
    try {
      const done = await replayEntry(library, entry);
      if (done) {
        applied = true;
        purged.push(...done);
      }
    } catch {
      // Unreadable, or storage refused it: the stored state stands.
    }
    journal.clear(entry.tab, entry.raw);
  }
  return { applied, purged };
}
