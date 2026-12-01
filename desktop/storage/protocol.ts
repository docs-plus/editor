/**
 * Messages between main and the storage worker (desktop architecture §2,
 * §7). Main has already validated every request at the IPC boundary; the
 * worker trusts main. Nothing is thrown across: every reply is a `Result`.
 *
 * Bytes travel as `Uint8Array`s whose buffers are transferred, so a
 * document crosses each boundary with one copy.
 *
 * No `node:*` imports: the dev storage host and unit tests dispatch to a
 * `Library` in-process with {@link dispatch}.
 */
import { checkImport } from "@/lib/doc-migrations/import-guard";

import type { ImportAssetInput, PutAssetInput } from "./engine/assets";
import type { AppendInput, LoadedContent } from "./engine/content";
import type { DerivedRows } from "./engine/derive";
import type { ImportDocInput } from "./engine/docs-copy";
import {
  StorageError,
  type StorageErrorEnvelope,
  toEnvelope,
} from "./engine/errors";
import type { FolderMoveItem } from "./engine/folders";
import type { Library, LibraryStatus } from "./engine/library";
import type {
  CreateDocInput,
  CreatedDoc,
  IndexChange,
  SidebarSnapshot,
} from "./engine/library-index";
import type {
  PutRemoteInput,
  RemoteStatus,
  SecretKind,
} from "./engine/remotes";
import type { SaveVersionInput } from "./engine/versions";

/** The result of a `Library` method, as a reply carries it. */
type Out<K extends keyof Library> = Library[K] extends (
  ...args: never[]
) => infer R
  ? R
  : never;

type None = Record<string, never>;
type ById = { id: string };
type Keys = { keys: { id: string; key: string }[] };

/** Every request: `args` in, `result` out. */
export type StorageOps = {
  load: { args: { docId: string; owner: string }; result: LoadedContent };
  append: {
    args: { docId: string; owner: string; record: AppendInput };
    result: number;
  };
  compact: {
    args: { docId: string; owner: string; state: Uint8Array; upToSeq: number };
    result: { foreign: null };
  };
  /** Main replays its registry after a worker restart. */
  claim: { args: { docId: string; owner: string }; result: null };
  /** Read-only: does the document exist? (deep links; nothing is claimed) */
  exists: { args: { docId: string }; result: boolean };
  close: { args: { docId: string; owner: string }; result: null };
  releaseOwner: { args: { owner: string }; result: null };
  /** Resolves after every request sent before it: all durable. */
  flush: { args: Record<string, never>; result: null };
  stateOf: { args: { docId: string }; result: Uint8Array };
  sidebar: { args: Record<string, never>; result: SidebarSnapshot };
  createDoc: { args: CreateDocInput; result: CreatedDoc };
  createFolder: {
    /** `id` is minted by the caller (the library port creates synchronously). */
    args: {
      id?: string;
      name: string;
      parentId?: string | null;
      sortKey?: string;
    };
    result: Out<"createFolder">;
  };
  // The library port (P2.6e: `lib/platform/desktop/library-index-rpc.ts`).
  renameFolder: { args: { id: string; name: string }; result: number };
  setFolderView: {
    args: {
      id: string;
      columns: {
        sort: string | null;
        view: string | null;
        group: string | null;
      };
    };
    result: number;
  };
  moveItems: {
    args: { items: FolderMoveItem[]; folderId: string | null };
    result: Out<"moveItems">;
  };
  trashFolder: { args: ById; result: Out<"trashFolder"> };
  restoreFolder: { args: ById; result: Out<"restoreFolder"> };
  purgeFolder: { args: ById; result: Out<"purgeFolder"> };
  duplicateDoc: {
    args: ById & { keepComments?: boolean };
    result: Out<"duplicateDoc">;
  };
  markOpened: { args: ById; result: number };
  renameTag: { args: { id: string; name: string }; result: Out<"renameTag"> };
  mergeTags: {
    args: { fromId: string; intoId: string };
    result: Out<"mergeTags">;
  };
  addTag: { args: { docId: string; tagId: string }; result: Out<"addTag"> };
  removeTag: { args: { docId: string; tagId: string }; result: number };
  pinDoc: { args: { id: string; pinKey: string }; result: number };
  unpinDoc: { args: ById; result: number };
  setPinKeys: { args: Keys; result: number };
  setSortKeys: { args: Keys; result: number };
  setPlaceView: {
    args: { place: string; json: string | null };
    result: number;
  };
  placeViews: { args: None; result: Out<"placeViews"> };
  trashList: { args: None; result: Out<"trashList"> };
  snippets: { args: { ids: string[] }; result: Out<"snippets"> };
  searchTitles: { args: { query: string }; result: Out<"searchTitles"> };
  searchHeadings: { args: { query: string }; result: Out<"searchHeadings"> };
  docHeadings: { args: { id: string }; result: Out<"docHeadings"> };
  // Derived rows (LK4a's `derive.put`; T21 times them).
  putDerived: {
    args: { docId: string; atSeq: number; rows: DerivedRows };
    result: Out<"putDerived">;
  };
  /**
   * The derive queue's next stale document with its `head_seq` and
   * content (LK4a); `skip` is the queue's failures this session. Read-only.
   */
  nextDerive: { args: { skip: string[] }; result: Out<"nextDerive"> };
  backlinks: { args: { linkKey: string }; result: Out<"backlinks"> };
  /** The link card's snippet and heading for a closed document (LK4). */
  linkPeek: {
    args: { id: string; tocId: string | null };
    result: Out<"linkPeek">;
  };
  /** Linked from (LK4): capped rows, the document count, `capped`. */
  linkedFrom: { args: { linkKey: string }; result: Out<"linkedFrom"> };
  trashDoc: { args: { id: string }; result: number };
  restoreDoc: {
    args: { id: string };
    result: ReturnType<Library["restoreDoc"]>;
  };
  purgeDoc: { args: { id: string }; result: number };
  createTag: {
    /** `id` is the caller's when no tag has the name's key yet. */
    args: { name: string; color?: string | null; id?: string };
    result: ReturnType<Library["createTag"]>;
  };
  setDocTags: { args: { docId: string; tagIds: string[] }; result: number };
  listDailyCopies: { args: Record<string, never>; result: string[] };
  readDailyCopy: { args: { date: string; docId: string }; result: Uint8Array };
  stats: { args: Record<string, never>; result: ReturnType<Library["stats"]> };
  // Settings (P2.9b): main's preferences and Back up now.
  readPrefs: { args: None; result: string | null };
  writePrefs: { args: { json: string }; result: null };
  // Per-document view (P2.9c-2): main has validated the width.
  docWidth: { args: { docId: string }; result: Out<"docWidth"> };
  setDocWidth: {
    args: { docId: string; width: Parameters<Library["setDocWidth"]>[1] };
    result: null;
  };
  // Settings › Page's "Reset them" and its Undo (main keeps the rows).
  docWidthCount: { args: None; result: number };
  clearDocWidths: { args: None; result: Out<"clearDocWidths"> };
  restoreDocWidths: {
    args: { rows: Parameters<Library["restoreDocWidths"]>[0] };
    result: number;
  };
  /** Starts today's copy now in the copy thread; `started` false if one runs. */
  backupNow: { args: None; result: { started: boolean } };
  // Single-file import (P2.8b).
  importDoc: {
    /** `images`: a `.tinydoc`'s assets main verified (P2.8+); checked again. */
    args: {
      input: ImportDocInput;
      state: Uint8Array;
      images?: ImportAssetInput[];
    };
    result: Out<"importDoc">;
  };
  findLineage: { args: { lineage: string }; result: Out<"findLineage"> };
  /** Restore from backup: is a document of this lineage here, live or trashed? */
  lineageStatus: {
    args: { lineage: string };
    result: Out<"lineageStatus">;
  };
  /** Restore from backup: has this lineage's copy the same content as `state`? */
  lineageMatches: {
    args: { lineage: string; state: Uint8Array };
    result: Out<"lineageMatches">;
  };
  // Multi-file import (IM1): duplicate skip by file hash.
  findImportSources: {
    args: { hashes: string[] };
    result: Out<"findImportSources">;
  };
  docIdentity: { args: { docId: string }; result: Out<"docIdentity"> };
  /**
   * The quit flush's last step: checkpoint, clear `unclean_exit`, close.
   * `deadlineAt` (`Date.now()` time) is when main stops waiting for the
   * worker to exit; a stopped copy's cleanup never runs past it (#223).
   */
  shutdown: { args: { deadlineAt?: number }; result: null };
  // Onboarding (OB1): the Playground's row and the first-run flag.
  onboarding: {
    args: { ensurePlayground: boolean };
    result: Out<"onboarding">;
  };
  setFirstRunDone: { args: None; result: null };
  setLastSeenVersion: { args: { version: string }; result: null };
  // Images (P2.6b): main has checked the window holds `docId`.
  putAsset: {
    args: { owner: string; input: PutAssetInput };
    result: { hex: string };
  };
  hasAssets: { args: { hexes: string[] }; result: string[] };
  recountAssets: {
    args: { docId: string; owner: string; hexes: string[] };
    result: null;
  };
  /** Stored sizes of present images: an export's total (P2.8+), the share pre-check (P4.4d). */
  assetSizes: {
    args: { hexes: string[] };
    result: { hex: string; size: number }[];
  };
  /** Tests and the dev host; the worker collects on its own idle passes. */
  readAsset: {
    args: { hex: string };
    result: { bytes: Uint8Array; mime: string } | null;
  };
  gcAssets: {
    args: { now?: number; graceMs?: number };
    result: { deleted: number; bytes: number; orphans: number };
  };
  // A document's "Load images" consent (OF2 follow-up, `doc_view`).
  remoteImages: { args: { docId: string }; result: boolean };
  setRemoteImages: { args: { docId: string; on: boolean }; result: null };
  // Live (P4.0, format 3). Main validates every request; secrets arrive and
  // leave sealed (`SecretStore`), and only main ever asks for them.
  readIdentity: { args: None; result: string | null };
  writeIdentity: { args: { json: string }; result: null };
  putRemote: { args: PutRemoteInput; result: Out<"putRemote"> };
  getRemote: { args: { docId: string }; result: Out<"getRemote"> };
  shareSize: { args: { docId: string }; result: Out<"shareSize"> };
  sharesInFolder: { args: { folderId: string }; result: Out<"sharesInFolder"> };
  findRemote: {
    args: { server: string; shareId: string };
    result: Out<"findRemote">;
  };
  listRemotes: { args: None; result: Out<"listRemotes"> };
  setRemoteStatus: {
    args: {
      docId: string;
      status: RemoteStatus;
      statusReason: string | null;
      shareId?: string;
    };
    result: Out<"setRemoteStatus">;
  };
  remoteSecrets: { args: { docId: string }; result: Out<"remoteSecrets"> };
  setRemoteSecret: {
    args: { docId: string; kind: SecretKind; sealed: Uint8Array | null };
    result: null;
  };
  deleteRemote: { args: { docId: string; shareId?: string }; result: boolean };
  // Share images (P4.4d, format 4): main's uploader and downloader only.
  confirmedShareBlobs: {
    args: { shareId: string; hashes: string[] };
    result: string[];
  };
  confirmShareBlobs: {
    args: { shareId: string; hashes: string[] };
    result: number;
  };
  forgetShareBlobs: {
    args: { shareId: string; hashes: string[] };
    result: number;
  };
  docBlobHashes: {
    args: { docId: string; hashes: string[] };
    result: string[];
  };
  putSharedAsset: {
    args: { input: Omit<PutAssetInput, "origin">; shareId: string };
    result: { hex: string };
  };
  saveVersion: {
    args: { docId: string; input: SaveVersionInput };
    result: Out<"saveVersion">;
  };
  listVersions: { args: { docId: string }; result: Out<"listVersions"> };
  readVersion: { args: { docId: string; id: number }; result: Uint8Array };
};

export type StorageOp = keyof StorageOps;

/** Filled in when a call's reply arrives: the worker's own time on it. */
export type CallMeter = { ms?: number };

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: StorageErrorEnvelope };

/** main → worker */
export type StorageRequest = {
  [K in StorageOp]: { id: number; op: K; args: StorageOps[K]["args"] };
}[StorageOp];

/** worker → main */
export type StorageMessage =
  | { type: "ready"; status: LibraryStatus; openMs: number }
  | { type: "open_failed"; error: StorageErrorEnvelope }
  /**
   * `ms`: how long the worker spent on this request itself, not counting
   * the time it waited behind others (main charges it to the window).
   */
  | { type: "reply"; id: number; result: Result<unknown>; ms?: number }
  /** Metadata changed (architecture §7 `index.changed`); main fans it out. */
  | { type: "index_changed"; rev: number; changes: IndexChange[] };

/** Options the worker is started with (`workerData`). */
export type StorageWorkerOptions = {
  dir: string;
  fullfsync?: boolean;
  synchronous?: "FULL" | "OFF";
  /** Durability soak only: protocol lines on fd 1. */
  trace?: boolean;
  /** How often the worker looks for idle work, in ms (default 5000). */
  idlePollMs?: number;
  /** Soak only: how long without a write counts as idle (default 30 s). */
  idleMs?: number;
  /**
   * Contract runs only: the clock grows by at least 1 ms a call, so two
   * Trash operations never share a time (the Trash list then orders by id).
   */
  strictClock?: boolean;
  /**
   * The daily-copy thread's bundle (`copy-worker.cjs`). `StorageClient`
   * defaults it to the worker's sibling. Without it, no daily copy runs.
   */
  copyWorkerPath?: string;
};

function run(library: Library, request: StorageRequest): unknown {
  switch (request.op) {
    case "load":
      return library.load(request.args.docId, request.args.owner);
    case "append":
      return library.append(
        request.args.docId,
        request.args.owner,
        request.args.record,
      );
    case "compact":
      return library.compact(
        request.args.docId,
        request.args.owner,
        request.args.state,
        request.args.upToSeq,
      );
    case "claim":
      library.claim(request.args.docId, request.args.owner);
      return null;
    case "exists":
      return library.exists(request.args.docId);
    case "close":
      library.close(request.args.docId, request.args.owner);
      return null;
    case "releaseOwner":
      library.releaseOwner(request.args.owner);
      return null;
    case "flush":
      return null;
    case "stateOf":
      return library.stateOf(request.args.docId);
    case "sidebar":
      return library.sidebar();
    case "createDoc":
      return library.createDoc(request.args);
    case "createFolder":
      return library.createFolder(request.args);
    case "renameFolder":
      return library.renameFolder(request.args.id, request.args.name);
    case "setFolderView":
      return library.setFolderView(request.args.id, request.args.columns);
    case "moveItems":
      return library.moveItems(request.args.items, request.args.folderId);
    case "trashFolder":
      return library.trashFolder(request.args.id);
    case "restoreFolder":
      return library.restoreFolder(request.args.id);
    case "purgeFolder":
      return library.purgeFolder(request.args.id);
    case "duplicateDoc":
      return library.duplicateDoc(request.args.id, {
        keepComments: request.args.keepComments === true,
      });
    case "markOpened":
      return library.markOpened(request.args.id);
    case "renameTag":
      return library.renameTag(request.args.id, request.args.name);
    case "mergeTags":
      return library.mergeTags(request.args.fromId, request.args.intoId);
    case "addTag":
      return library.addTag(request.args.docId, request.args.tagId);
    case "removeTag":
      return library.removeTag(request.args.docId, request.args.tagId);
    case "pinDoc":
      return library.pinDoc(request.args.id, request.args.pinKey);
    case "unpinDoc":
      return library.unpinDoc(request.args.id);
    case "setPinKeys":
      return library.setPinKeys(request.args.keys);
    case "setSortKeys":
      return library.setSortKeys(request.args.keys);
    case "setPlaceView":
      return library.setPlaceView(request.args.place, request.args.json);
    case "placeViews":
      return library.placeViews();
    case "trashList":
      return library.trashList();
    case "snippets":
      return library.snippets(request.args.ids);
    case "searchTitles":
      return library.searchTitles(request.args.query);
    case "searchHeadings":
      return library.searchHeadings(request.args.query);
    case "docHeadings":
      return library.docHeadings(request.args.id);
    case "putDerived":
      return library.putDerived(
        request.args.docId,
        request.args.atSeq,
        request.args.rows,
      );
    case "nextDerive":
      return library.nextDerive(request.args.skip);
    case "backlinks":
      return library.backlinks(request.args.linkKey);
    case "linkPeek":
      return library.linkPeek(request.args.id, request.args.tocId);
    case "linkedFrom":
      return library.linkedFrom(request.args.linkKey);
    case "trashDoc":
      return library.trashDoc(request.args.id);
    case "restoreDoc":
      return library.restoreDoc(request.args.id);
    case "purgeDoc":
      return library.purgeDoc(request.args.id);
    case "createTag":
      return library.createTag(
        request.args.name,
        request.args.color ?? null,
        request.args.id,
      );
    case "setDocTags":
      return library.setDocTags(request.args.docId, request.args.tagIds);
    case "listDailyCopies":
      return library.listDailyCopies();
    case "readDailyCopy":
      return library.readDailyCopy(request.args.date, request.args.docId);
    case "stats":
      return library.stats();
    case "readPrefs":
      return library.readPrefs();
    case "writePrefs":
      return library.writePrefs(request.args.json);
    case "docWidth":
      return library.docWidth(request.args.docId);
    case "setDocWidth":
      return library.setDocWidth(request.args.docId, request.args.width);
    case "docWidthCount":
      return library.docWidthCount();
    case "clearDocWidths":
      return library.clearDocWidths();
    case "restoreDocWidths":
      return library.restoreDocWidths(request.args.rows);
    case "backupNow":
      // The worker runs it in its copy thread (`worker.ts`); a host with no
      // copy thread (the dev storage host) has no backups to take.
      return { started: false };
    case "importDoc": {
      // The import guard (P2.6) before anything is written: size, Yjs,
      // and only node, mark and root names this build knows.
      const verdict = checkImport(request.args.state);
      if (!verdict.ok) throw new StorageError(verdict.code, verdict.code);
      return library.importDoc(
        request.args.input,
        request.args.state,
        request.args.images,
      );
    }
    case "findLineage":
      return library.findLineage(request.args.lineage);
    case "lineageStatus":
      return library.lineageStatus(request.args.lineage);
    case "lineageMatches":
      return library.lineageMatches(request.args.lineage, request.args.state);
    case "findImportSources":
      return library.findImportSources(request.args.hashes);
    case "docIdentity":
      return library.docIdentity(request.args.docId);
    case "shutdown":
      library.shutdown();
      return null;
    case "putAsset":
      return library.putAsset(request.args.owner, request.args.input);
    case "hasAssets":
      return library.hasAssets(request.args.hexes);
    case "recountAssets":
      library.recountAssets(
        request.args.docId,
        request.args.owner,
        request.args.hexes,
      );
      return null;
    case "readAsset":
      return library.readAsset(request.args.hex);
    case "assetSizes":
      return library.assetSizes(request.args.hexes);
    case "gcAssets":
      return library.gcAssets(request.args.now, request.args.graceMs);
    case "remoteImages":
      return library.remoteImages(request.args.docId);
    case "setRemoteImages":
      library.setRemoteImages(request.args.docId, request.args.on);
      return null;
    case "readIdentity":
      return library.readIdentity();
    case "writeIdentity":
      return library.writeIdentity(request.args.json);
    case "putRemote":
      return library.putRemote(request.args);
    case "sharesInFolder":
      return library.sharesInFolder(request.args.folderId);
    case "shareSize":
      return library.shareSize(request.args.docId);
    case "getRemote":
      return library.getRemote(request.args.docId);
    case "findRemote":
      return library.findRemote(request.args.server, request.args.shareId);
    case "listRemotes":
      return library.listRemotes();
    case "setRemoteStatus":
      return library.setRemoteStatus(
        request.args.docId,
        request.args.status,
        request.args.statusReason,
        request.args.shareId,
      );
    case "remoteSecrets":
      return library.remoteSecrets(request.args.docId);
    case "setRemoteSecret":
      return library.setRemoteSecret(
        request.args.docId,
        request.args.kind,
        request.args.sealed,
      );
    case "deleteRemote":
      return library.deleteRemote(request.args.docId, request.args.shareId);
    case "confirmedShareBlobs":
      return library.confirmedShareBlobs(
        request.args.shareId,
        request.args.hashes,
      );
    case "confirmShareBlobs":
      return library.confirmShareBlobs(
        request.args.shareId,
        request.args.hashes,
      );
    case "forgetShareBlobs":
      return library.forgetShareBlobs(
        request.args.shareId,
        request.args.hashes,
      );
    case "docBlobHashes":
      return library.docBlobHashes(request.args.docId, request.args.hashes);
    case "putSharedAsset":
      return library.putSharedAsset(request.args.input, request.args.shareId);
    case "saveVersion":
      return library.saveVersion(request.args.docId, request.args.input);
    case "listVersions":
      return library.listVersions(request.args.docId);
    case "readVersion":
      return library.readVersion(request.args.docId, request.args.id);
    case "onboarding":
      return library.onboarding(request.args.ensurePlayground === true);
    case "setFirstRunDone":
      return library.setFirstRunDone();
    case "setLastSeenVersion":
      return library.setLastSeenVersion(request.args.version);
  }
}

/** Runs one request; a failure becomes an envelope, never a throw. */
export function dispatch(
  library: Library,
  request: StorageRequest,
): Result<unknown> {
  try {
    return { ok: true, value: run(library, request) };
  } catch (error) {
    return { ok: false, error: toEnvelope(error) };
  }
}

/** The `ArrayBuffer`s in a value that can move instead of being copied. */
export function transferablesOf(value: unknown): ArrayBuffer[] {
  const found: ArrayBuffer[] = [];
  const seen = new Set<ArrayBuffer>();
  const visit = (item: unknown, depth: number) => {
    if (depth > 3 || item === null || typeof item !== "object") return;
    if (item instanceof Uint8Array) {
      const { buffer } = item;
      // Only a buffer the view owns whole; never a pooled or shared one.
      if (
        buffer instanceof ArrayBuffer &&
        item.byteOffset === 0 &&
        item.byteLength === buffer.byteLength &&
        !seen.has(buffer)
      ) {
        seen.add(buffer);
        found.push(buffer);
      }
      return;
    }
    if (Array.isArray(item)) {
      for (const entry of item) visit(entry, depth + 1);
      return;
    }
    for (const entry of Object.values(item)) visit(entry, depth + 1);
  };
  visit(value, 0);
  return found;
}
