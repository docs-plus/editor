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

import type { LibraryDb } from "./library-db";
import { bumpRev, mintLinkKey } from "./library-docs";
import {
  type DocRow,
  type FolderRow,
  listKey,
  type MetaRow,
  NO_KEY,
  STORES,
  staleFlag,
} from "./library-schema";

/** The channel every tab's index writes are announced on (§4.1). */
export const LIBRARY_CHANNEL = "tinydocy-library";

/** `meta` key of the list choices of every place (`listPlaceKey`). */
export const LIST_VIEWS_KEY = "list_views";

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
      // Requests complete in order: every result is in by the last one.
      views.onsuccess = guard(() => {
        const value = (views.result as MetaRow | undefined)?.value;
        done({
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
  now?: () => number;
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

  /**
   * Opens the index over `library`: reads every row, then is ready. Other
   * tabs' writes reload it; call `destroy()` when the library closes.
   */
  static async open(
    options: Omit<IdbDocumentIndexOptions, "rows">,
  ): Promise<IdbDocumentIndex> {
    const rows = await readLibraryRows(await options.library);
    return new IdbDocumentIndex({ ...options, rows });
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
        const data = event.data as { type?: unknown; from?: unknown } | null;
        if (data?.type === "index-changed" && data.from !== this.instance)
          this.reload();
      };
    }
    if (options.rows) this.adopt(options.rows, "load");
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
    title?: string;
    folderId?: string | null;
  }): DocumentEntry | null {
    if (!this.writable()) return null;
    const folderId = init?.folderId ?? null;
    if (folderId !== null && !this.liveFolder(folderId)) return null;
    const row = newDocRow({
      id: crypto.randomUUID(),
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
   * Deletes everything in the Trash for good: documents with their content,
   * and trashed folders. The caller holds the maintenance lock and skips
   * documents open anywhere (§4.1); `ids` limits it to those documents.
   */
  purgeTrash(ids?: ReadonlySet<string>): void {
    if (!this.writable()) return;
    const dropDocs = [...this.docs.values()]
      .filter((row) => !isLive(row) && (!ids || ids.has(row.id)))
      .map((row) => row.id);
    const dropFolders = ids
      ? []
      : [...this.folders.values()]
          .filter((row) => !isLive(row))
          .map((row) => row.id);
    if (dropDocs.length === 0 && dropFolders.length === 0) return;
    for (const id of dropDocs) {
      this.docs.delete(id);
      this.docTags.delete(id);
    }
    for (const id of dropFolders) this.folders.delete(id);
    this.order = this.order.filter((id) => this.docs.has(id));
    this.commit({ dropDocs, dropFolders });
    if (dropDocs.length > 0 && this.options.onPurged) {
      const purged = this.options.onPurged;
      void this.writes.then(() => purged(dropDocs));
    }
  }

  destroy(): void {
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

  /** Publishes the change now and stores it next, in order. */
  private commit(change: Change): void {
    for (const [id, patch] of change.docs ?? []) this.applyDoc(id, patch);
    this.publish("change");
    this.pending++;
    this.writes = this.writes
      .then(() => this.write(change))
      .then(
        () => this.announce(),
        (error: unknown) => {
          this.options.onError?.(error);
          // Show what is stored, not what failed to be.
          this.reload();
        },
      )
      .finally(() => {
        this.pending--;
      });
  }

  private announce(): void {
    try {
      this.channel?.postMessage({ type: "index-changed", from: this.instance });
    } catch {
      // A closed channel: other tabs reload on visibility anyway.
    }
  }

  private async write(change: Change): Promise<void> {
    const library = await this.library;
    const stores = new Set<(typeof STORES)[keyof typeof STORES]>([STORES.meta]);
    if (change.newDocs?.length || change.docs?.size) stores.add(STORES.docs);
    if (change.folders?.length || change.dropFolders?.length)
      stores.add(STORES.folders);
    if (change.dropDocs?.length) {
      for (const store of [
        STORES.docs,
        STORES.snapshots,
        STORES.updates,
        STORES.docTags,
        STORES.docView,
        STORES.md,
      ])
        stores.add(store);
    }
    if (change.tags?.length || change.dropTags?.length) stores.add(STORES.tags);
    if (change.addDocTags?.length || change.dropDocTags?.length)
      stores.add(STORES.docTags);
    return library.run<void>(
      [...stores],
      "readwrite",
      change.relaxed ? "relaxed" : "strict",
      (tx, { guard }) => {
        const docs = stores.has(STORES.docs)
          ? tx.objectStore(STORES.docs)
          : null;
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
        if (stores.has(STORES.folders)) {
          const folders = tx.objectStore(STORES.folders);
          for (const row of change.folders ?? []) folders.put(row);
          for (const id of change.dropFolders ?? []) folders.delete(id);
        }
        if (stores.has(STORES.docTags)) {
          const docTags = tx.objectStore(STORES.docTags);
          for (const row of change.dropDocTags ?? [])
            docTags.delete([row.doc_id, row.tag_id]);
          for (const row of change.addDocTags ?? []) docTags.put(row);
        }
        if (stores.has(STORES.tags)) {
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
          const tagged = tx.objectStore(STORES.docTags);
          const links = tagged.getAllKeys(library.docTagRange(id));
          links.onsuccess = guard(() => {
            for (const key of links.result) tagged.delete(key);
          });
        }
        bumpRev(tx);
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
