"use client";

/**
 * The library's per-window state and file operations, shared by the files
 * sidebar, Quick Open and Move to… (desktop and the web library, D3). The
 * host passes a `LibraryIndex` and says what opening means; everything
 * else (expanded folders, rename, the undo stack, recent Move to…
 * destinations, drag and drop) lives here, per window.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { announce } from "@/lib/announce";
import { createFileUndoStack } from "@/lib/library/file-undo";
import {
  canCreateFolderIn,
  folderPath,
  indexFolders,
  MAX_FOLDER_DEPTH,
  moveRefusalMessage,
} from "@/lib/library/folder-rules";
import type { OpenTarget } from "@/lib/library/library-keys";
import { compareManual } from "@/lib/library/list-rows";
import type { LibraryPlace } from "@/lib/library/list-view";
import {
  entryTitle,
  itemKey,
  parseItemKey,
  pinnedEntries,
} from "@/lib/library/tree-rows";
import type {
  LibraryIndex,
  LibraryIndexSnapshot,
  LibraryItemRef,
  TrashedItem,
} from "@/lib/platform/document-index";

import { ItemMenu, type ItemMenuEntry, type MenuAnchor } from "./item-menu";
import { LibraryDnd } from "./library-dnd";
import { MoveToDialog } from "./move-to-dialog";
import { QuickOpen } from "./quick-open";
import { TagMergeDialog } from "./tag-merge-dialog";

export type { LibraryPlace };

export interface LibraryHostProps {
  index: LibraryIndex;
  /** Opens a document in this tab, a new tab or a new window. */
  onOpenDocument: (id: string, target: OpenTarget) => void;
  /** Shows a list (Recent, Pinned, a folder, a tag, Trash) in the main area. */
  onOpenPlace?: (place: LibraryPlace, target: OpenTarget) => void;
  /**
   * Renames a document. The first heading is its only title (details spec
   * §2.3): desktop and the web library must route this through the editor
   * (`setTitleText`, open or closed), or the next save rewrites the stored
   * title from the heading. Defaults to `index.rename`, for hosts whose
   * index title is the source (tests, the harness).
   */
  onRenameDocument?: (id: string, title: string) => void;
  /** The document open in this tab, if any (`aria-current`). */
  activeDocumentId?: string | null;
  /** Import, Export and Daily Snapshots, where the host has files (desktop). */
  fileActions?: LibraryFileActions | null;
  children?: ReactNode;
}

/**
 * File operations a host offers (P2.8b): the desktop window passes them,
 * the web library has none yet (IM4, P2.10). Each item appears only when
 * its action is given.
 */
export interface LibraryFileActions {
  /** Import… into a folder (null: the Library root). */
  importFiles?(folderId: string | null): void;
  exportDocument?(id: string, format: "md" | "tinydoc"): void;
  /** Daily Snapshots…: a read-only look at the document's daily copies. */
  openSnapshots?(id: string): void;
  /** Version History…: the document's saved versions (P4.8). */
  openVersions?(id: string): void;
  /**
   * Copy Link to Document (search-linking §4.2): offered only by a host
   * whose editors follow document links (desktop today; the web library
   * once it has a link host).
   */
  copyDocumentLink?(id: string): void;
  /**
   * Show in Finder for a document (UX §5.6): its readable backup file.
   * `label` is the OS's own name for it (Show in Finder / File Explorer /
   * Files).
   */
  revealBackup?: { label: string; run(id: string): void };
}

export const RECENT_DESTINATIONS = 3;
const NEW_FOLDER = "New Folder";

interface MenuState {
  /** A fresh menu instance per open. */
  serial: number;
  item: LibraryItemRef;
  anchor: MenuAnchor;
  /** Where focus goes when the menu closes. */
  returnFocus: HTMLElement | null;
  /** The menu was opened on a pinned row. */
  pinned: boolean;
  /** Entries the row's list adds (Move Up / Move Down in a Manual list). */
  extra?: readonly ItemMenuEntry[];
}

interface FocusRequest {
  key: string;
  /** Changes on every request, so the same key can be asked twice. */
  serial: number;
}

export interface LibraryActions {
  open(id: string, target?: OpenTarget): void;
  openPlace(place: LibraryPlace, target?: OpenTarget): void;
  createDocument(folderId: string | null): void;
  /**
   * New Document by the fixed rule (preferences design §5): in the folder
   * that has focus in the sidebar, else at the Library root. ⌘N and the
   * Library header's button use it.
   */
  createDocumentHere(): void;
  /** The tree reports the folder of the row that has focus (null: none). */
  setFocusedFolder(folderId: string | null): void;
  /** Creates "New Folder" in `parentId` and starts renaming it. */
  createFolder(parentId: string | null): void;
  rename(item: LibraryItemRef, name: string): void;
  /**
   * Moves to Trash with an Undo pill. Undo reveals the first item in the
   * tree, or calls `onUndone` (a list focuses its own row).
   */
  trash(
    items: readonly LibraryItemRef[],
    focusAfter?: string | null,
    onUndone?: (first: LibraryItemRef) => void,
  ): void;
  /** Moves; announces a refusal. True when it moved. */
  move(items: readonly LibraryItemRef[], folderId: string | null): boolean;
  pin(id: string): void;
  unpin(id: string): void;
  /** Moves a pinned document to `toIndex` among the pinned. */
  movePin(id: string, toIndex: number): void;
  /** Moves a document within its folder's Manual order (undoable). */
  moveInFolder(id: string, toIndex: number): void;
  undo(): void;
  toggleFolder(id: string, open?: boolean): void;
  expandFolders(ids: readonly string[]): void;
  /** Expands a row's ancestors and focuses it in the tree. */
  reveal(item: LibraryItemRef): void;
  startRename(item: LibraryItemRef): void;
  stopRename(): void;
  openMoveTo(items: readonly LibraryItemRef[]): void;
  openQuickOpen(): void;
  openMenu(
    item: LibraryItemRef,
    anchor: MenuAnchor,
    pinned?: boolean,
    extra?: readonly ItemMenuEntry[],
  ): void;
  /** Restores Trash list items: documents to their folder, folders whole. */
  restoreTrashed(items: readonly TrashedItem[]): void;
  /** Shows or hides the sidebar's Tags section (collapsed by default). */
  toggleTags(open?: boolean): void;
  startTagRename(id: string): void;
  stopTagRename(): void;
  /**
   * Renames a tag everywhere; a name another tag has asks to merge them
   * (details §3). True when renamed (or unchanged).
   */
  renameTag(id: string, name: string): boolean;
}

export interface LibraryContextValue {
  index: LibraryIndex;
  snapshot: LibraryIndexSnapshot;
  activeDocumentId: string | null;
  expanded: ReadonlySet<string>;
  /** The item key being renamed in the tree. */
  renaming: string | null;
  focusRequest: FocusRequest | null;
  recentDestinations: readonly (string | null)[];
  /** The sidebar's Tags section is expanded. */
  tagsOpen: boolean;
  /** The tag being renamed in the sidebar. */
  renamingTag: string | null;
  actions: LibraryActions;
  fileActions: LibraryFileActions | null;
}

const LibraryContext = createContext<LibraryContextValue | null>(null);

export function useLibrary(): LibraryContextValue {
  const value = useContext(LibraryContext);
  if (!value) throw new Error("useLibrary needs a <LibraryProvider>");
  return value;
}

function quote(text: string): string {
  return `“${text}”`;
}

function documents(count: number): string {
  return `${count} ${count === 1 ? "document" : "documents"}`;
}

/** The name a new folder gets: "New Folder", "New Folder 2"… */
function unusedFolderName(
  snapshot: LibraryIndexSnapshot,
  parentId: string | null,
): string {
  const taken = new Set(
    snapshot.folders
      .filter((folder) => folder.parentId === parentId)
      .map((folder) => folder.name),
  );
  if (!taken.has(NEW_FOLDER)) return NEW_FOLDER;
  for (let n = 2; ; n++) {
    if (!taken.has(`${NEW_FOLDER} ${n}`)) return `${NEW_FOLDER} ${n}`;
  }
}

function focusSoon(element: HTMLElement | null): void {
  if (!element) return;
  requestAnimationFrame(() => {
    if (element.isConnected) element.focus();
  });
}

export function LibraryProvider({
  index,
  onOpenDocument,
  onOpenPlace,
  onRenameDocument,
  activeDocumentId = null,
  fileActions = null,
  children,
}: LibraryHostProps) {
  const subscribe = useCallback(
    (onChange: () => void) => index.subscribe(onChange),
    [index],
  );
  const read = useCallback(() => index.snapshot(), [index]);
  const snapshot = useSyncExternalStore(subscribe, read, read);

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [renaming, setRenaming] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [recentDestinations, setRecentDestinations] = useState<
    (string | null)[]
  >([]);
  const [moveTo, setMoveTo] = useState<{
    items: LibraryItemRef[];
    returnFocus: HTMLElement | null;
  } | null>(null);
  const [quickOpen, setQuickOpen] = useState<{
    returnFocus: HTMLElement | null;
  } | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [renamingTag, setRenamingTag] = useState<string | null>(null);
  const [merge, setMerge] = useState<{
    fromId: string;
    intoId: string;
  } | null>(null);
  const [undoStack] = useState(createFileUndoStack);

  // Actions read the host's latest callbacks through a ref, so the actions
  // object is stable and rows never re-render because of it.
  const latest = useRef({ onOpenDocument, onOpenPlace, onRenameDocument });
  latest.current = { onOpenDocument, onOpenPlace, onRenameDocument };
  /** The folder of the focused tree row, while focus is in the sidebar. */
  const focusedFolder = useRef<string | null>(null);
  const serial = useRef(0);
  const menuSerial = useRef(0);

  const actions = useMemo<LibraryActions>(() => {
    // The index, not the last render: an action right after a write (reveal
    // after a move) must see that write.
    const now = () => index.snapshot();
    const labelOf = (item: LibraryItemRef) => {
      const snap = now();
      if (item.kind === "folder") {
        return snap.folders.find((folder) => folder.id === item.id)?.name ?? "";
      }
      const doc = snap.items.find((entry) => entry.id === item.id);
      return doc ? entryTitle(doc) : "";
    };
    const folderName = (id: string | null) =>
      id === null
        ? "Library"
        : (now().folders.find((folder) => folder.id === id)?.name ?? "Library");
    const requestFocus = (key: string) => {
      serial.current += 1;
      setFocusRequest({ key, serial: serial.current });
    };
    const expandAncestors = (folderId: string | null) => {
      const path = folderPath(indexFolders(now().folders), folderId);
      if (path.length === 0) return;
      setExpanded((current) => {
        if (path.every((folder) => current.has(folder.id))) return current;
        const next = new Set(current);
        for (const folder of path) next.add(folder.id);
        return next;
      });
    };
    const parentOf = (item: LibraryItemRef): string | null => {
      const snap = now();
      return item.kind === "doc"
        ? (snap.items.find((entry) => entry.id === item.id)?.folderId ?? null)
        : (snap.folders.find((folder) => folder.id === item.id)?.parentId ??
            null);
    };

    const self: LibraryActions = {
      open(id, target = "current") {
        index.markOpened(id);
        latest.current.onOpenDocument(id, target);
      },
      openPlace(place, target = "current") {
        latest.current.onOpenPlace?.(place, target);
      },
      createDocument(folderId) {
        const entry = index.create({ title: "", folderId });
        if (!entry) {
          announce("Couldn't create a document. Try again in a moment.");
          return;
        }
        // Focus goes to the new document's title (UX §8.2), not the row.
        expandAncestors(folderId);
        self.open(entry.id);
      },
      createDocumentHere() {
        const id = focusedFolder.current;
        const live = id !== null && now().folders.some((f) => f.id === id);
        self.createDocument(live ? id : null);
      },
      setFocusedFolder(folderId) {
        focusedFolder.current = folderId;
      },
      createFolder(parentId) {
        const snap = now();
        if (!canCreateFolderIn(indexFolders(snap.folders), parentId)) {
          announce(`Folders can be nested ${MAX_FOLDER_DEPTH} levels deep.`);
          return;
        }
        const folder = index.createFolder({
          name: unusedFolderName(snap, parentId),
          parentId,
        });
        if (!folder) {
          announce("Couldn't create a folder. Try again in a moment.");
          return;
        }
        expandAncestors(parentId);
        setRenaming(itemKey({ kind: "folder", id: folder.id }));
      },
      rename(item, name) {
        const clean = name.trim();
        const snap = now();
        const before =
          item.kind === "folder"
            ? (snap.folders.find((folder) => folder.id === item.id)?.name ?? "")
            : (snap.items.find((entry) => entry.id === item.id)?.title ?? "");
        if (clean === before.trim() || (item.kind === "folder" && !clean)) {
          return;
        }
        const renameDocument = (id: string, title: string) => {
          const host = latest.current.onRenameDocument;
          if (host) host(id, title);
          else index.rename(id, title);
        };
        if (item.kind === "folder") index.renameFolder(item.id, clean);
        else renameDocument(item.id, clean);
        undoStack.push({
          label: "Rename",
          undo: () => {
            if (item.kind === "folder") index.renameFolder(item.id, before);
            else renameDocument(item.id, before);
            requestFocus(itemKey(item));
          },
        });
      },
      trash(items, focusAfter, onUndone) {
        const docs = items.filter((item) => item.kind === "doc");
        const folders = items.filter((item) => item.kind === "folder");
        const firstLabel = items.length === 1 ? labelOf(items[0]) : "";
        void (async () => {
          const docResult =
            docs.length > 0
              ? await index.trash(docs.map((doc) => doc.id))
              : { trashed: [], failed: [] };
          const trashedFolders = (
            await Promise.all(folders.map((f) => index.trashFolder(f.id)))
          ).filter((folder) => folder !== null);
          const count = docResult.trashed.length + trashedFolders.length;
          if (count === 0) {
            announce("Couldn't move that to Trash.");
            return;
          }
          if (focusAfter) requestFocus(focusAfter);
          const inside = trashedFolders.reduce((n, f) => n + f.docCount, 0);
          let message: string;
          if (trashedFolders.length === 1 && docResult.trashed.length === 0) {
            message =
              inside > 0
                ? `Moved ${quote(trashedFolders[0].name)} and ${documents(inside)} to Trash.`
                : `Moved ${quote(trashedFolders[0].name)} to Trash.`;
          } else if (count === 1) {
            message = `Moved ${quote(firstLabel || docResult.trashed[0].title)} to Trash.`;
          } else if (trashedFolders.length === 0) {
            message = `Moved ${documents(count)} to Trash.`;
          } else {
            message = `Moved ${count} items to Trash.`;
          }
          const entry = undoStack.push({
            label: "Move to Trash",
            undo: async () => {
              for (const folder of trashedFolders) {
                await index.restoreFolder(folder.id);
              }
              if (docResult.trashed.length > 0) {
                await index.restore(docResult.trashed);
              }
              const first = docResult.trashed[0]
                ? { kind: "doc" as const, id: docResult.trashed[0].id }
                : { kind: "folder" as const, id: trashedFolders[0].id };
              if (onUndone) onUndone(first);
              else self.reveal(first);
            },
          });
          announce(message, {
            action: { label: "Undo", run: () => void undoStack.run(entry) },
          });
        })();
      },
      move(items, folderId) {
        const firstLabel = items.length === 1 ? labelOf(items[0]) : "";
        const result = index.moveItems(items, folderId);
        if (!result.ok) {
          announce(moveRefusalMessage(result.reason));
          return false;
        }
        setRecentDestinations((current) =>
          [folderId, ...current.filter((id) => id !== folderId)].slice(
            0,
            RECENT_DESTINATIONS,
          ),
        );
        const moved = Object.entries(result.from).filter(
          ([, from]) => from !== folderId,
        );
        if (moved.length === 0) return true;
        const where = folderName(folderId);
        const entry = undoStack.push({
          label: "Move",
          undo: () => {
            const byParent = new Map<string | null, LibraryItemRef[]>();
            for (const [key, from] of moved) {
              const ref = parseItemKey(key);
              if (!ref) continue;
              const list = byParent.get(from) ?? [];
              list.push(ref);
              byParent.set(from, list);
            }
            for (const [from, refs] of byParent) index.moveItems(refs, from);
            self.reveal(items[0]);
          },
        });
        announce(
          items.length === 1
            ? `Moved ${quote(firstLabel)} to ${where}.`
            : `Moved ${items.length} items to ${where}.`,
          { action: { label: "Undo", run: () => void undoStack.run(entry) } },
        );
        return true;
      },
      pin(id) {
        index.pin(id);
        undoStack.push({ label: "Pin", undo: () => index.unpin(id) });
      },
      unpin(id) {
        index.unpin(id);
        undoStack.push({ label: "Unpin", undo: () => index.pin(id) });
      },
      movePin(id, to) {
        const pinned = pinnedEntries(now());
        const at = pinned.findIndex((item) => item.id === id);
        if (at < 0 || to < 0 || to >= pinned.length || to === at) return;
        index.movePin(id, to);
        undoStack.push({ label: "Move", undo: () => index.movePin(id, at) });
      },
      moveInFolder(id, to) {
        const doc = now().items.find((entry) => entry.id === id);
        if (!doc) return;
        const order = now()
          .items.filter(
            (entry) => (entry.folderId ?? null) === (doc.folderId ?? null),
          )
          .sort(compareManual);
        const at = order.findIndex((entry) => entry.id === id);
        if (to < 0 || to >= order.length || to === at) return;
        index.moveInFolder(id, to);
        undoStack.push({
          label: "Move",
          undo: () => index.moveInFolder(id, at),
        });
      },
      undo() {
        void undoStack.undo().then((done) => {
          if (!done) announce("Nothing to undo.");
        });
      },
      toggleFolder(id, open) {
        setExpanded((current) => {
          const want = open ?? !current.has(id);
          if (want === current.has(id)) return current;
          const next = new Set(current);
          if (want) next.add(id);
          else next.delete(id);
          return next;
        });
      },
      expandFolders(ids) {
        setExpanded((current) => {
          if (ids.every((id) => current.has(id))) return current;
          return new Set([...current, ...ids]);
        });
      },
      reveal(item) {
        expandAncestors(parentOf(item));
        requestFocus(itemKey(item));
      },
      startRename(item) {
        // The field takes focus itself; focusing the row would blur it.
        expandAncestors(parentOf(item));
        setRenaming(itemKey(item));
      },
      stopRename() {
        setRenaming(null);
      },
      openMoveTo(items) {
        if (items.length === 0) return;
        setMenu(null);
        setMoveTo({
          items: [...items],
          returnFocus: document.activeElement as HTMLElement | null,
        });
      },
      openQuickOpen() {
        setQuickOpen(
          (current) =>
            current ?? {
              returnFocus: document.activeElement as HTMLElement | null,
            },
        );
      },
      openMenu(item, anchor, pinned = false, extra) {
        // Shift+F10 can also raise the browser's own `contextmenu` event:
        // one menu at a time, the first one wins.
        const returnFocus = document.activeElement as HTMLElement | null;
        menuSerial.current += 1;
        const serial = menuSerial.current;
        setMenu(
          (current) =>
            current ?? { item, anchor, pinned, returnFocus, serial, extra },
        );
      },
      restoreTrashed(items) {
        const docs = items.filter((item) => item.kind === "doc");
        const folders = items.filter((item) => item.kind === "folder");
        void (async () => {
          const docResults =
            docs.length > 0
              ? ((await index.restore(
                  docs.map((doc) => ({ id: doc.id, title: doc.title })),
                )) ?? {})
              : {};
          const folderResults = await Promise.all(
            folders.map((folder) => index.restoreFolder(folder.id)),
          );
          const restoredDocs = docs.filter(
            (doc) => docResults[doc.id] === "restored",
          );
          const restoredFolders = folders.filter(
            (_, at) =>
              folderResults[at] === "restored" ||
              folderResults[at] === "restored_to_root",
          );
          const count = restoredDocs.length + restoredFolders.length;
          if (count === 0) {
            announce("Couldn't restore that. It may have been deleted.");
            return;
          }
          if (count > 1) {
            announce(`Restored ${count} items.`);
          } else if (restoredDocs.length === 1) {
            const doc = restoredDocs[0];
            const home = now().items.find((entry) => entry.id === doc.id);
            const where = folderName(home?.folderId ?? null);
            announce(`Restored ${quote(entryTitle(doc))} to ${where}.`);
          } else {
            const folder = restoredFolders[0];
            const toRoot =
              folderResults[folders.indexOf(folder)] === "restored_to_root";
            announce(
              toRoot
                ? `Restored ${quote(folder.name)} to Library because its folder was deleted.`
                : `Restored ${quote(folder.name)} to ${folderName(folder.parentId)}.`,
            );
          }
        })();
      },
      toggleTags(open) {
        setTagsOpen((current) => open ?? !current);
      },
      startTagRename(id) {
        setTagsOpen(true);
        setRenamingTag(id);
      },
      stopTagRename() {
        setRenamingTag(null);
      },
      renameTag(id, name) {
        const result = index.renameTag(id, name);
        if (result.ok) return true;
        if (result.reason === "exists") {
          setMerge({ fromId: id, intoId: result.tagId });
        } else if (result.reason === "invalid") {
          announce("A tag needs a name.");
        } else {
          announce("Couldn't rename that tag. Try again in a moment.");
        }
        return false;
      },
    };
    return self;
  }, [index, undoStack]);

  const value = useMemo<LibraryContextValue>(
    () => ({
      index,
      snapshot,
      activeDocumentId,
      expanded,
      renaming,
      focusRequest,
      recentDestinations,
      tagsOpen,
      renamingTag,
      actions,
      fileActions,
    }),
    [
      index,
      snapshot,
      activeDocumentId,
      expanded,
      renaming,
      focusRequest,
      recentDestinations,
      tagsOpen,
      renamingTag,
      actions,
      fileActions,
    ],
  );

  return (
    <LibraryContext.Provider value={value}>
      <LibraryDnd>{children}</LibraryDnd>
      {moveTo && (
        <MoveToDialog
          items={moveTo.items}
          onClose={(moved) => {
            const { returnFocus, items } = moveTo;
            setMoveTo(null);
            if (moved && items[0]) actions.reveal(items[0]);
            else focusSoon(returnFocus);
          }}
        />
      )}
      {quickOpen && (
        <QuickOpen
          onClose={(opened) => {
            const { returnFocus } = quickOpen;
            setQuickOpen(null);
            if (!opened) focusSoon(returnFocus);
          }}
        />
      )}
      {menu && (
        <ItemMenu
          key={menu.serial}
          item={menu.item}
          anchor={menu.anchor}
          pinned={menu.pinned}
          extra={menu.extra}
          onClose={(keepFocus) => {
            const { returnFocus } = menu;
            setMenu(null);
            if (!keepFocus) focusSoon(returnFocus);
          }}
        />
      )}
      {merge && (
        <TagMergeDialog
          fromId={merge.fromId}
          intoId={merge.intoId}
          onClose={(merged) => {
            const { fromId, intoId } = merge;
            setMerge(null);
            const tags = index.snapshot().tags;
            const name = (id: string) =>
              tags.find((tag) => tag.id === id)?.name ?? "";
            const from = name(fromId);
            if (merged && index.mergeTags(fromId, intoId)) {
              announce(`Merged ${quote(from)} into ${quote(name(intoId))}.`);
            }
            // Back to the tag's row (the rename field is gone): the source
            // after Cancel, the tag it merged into after Merge.
            const row = (id: string) =>
              document.querySelector<HTMLElement>(
                `[data-tag-row="${CSS.escape(id)}"]`,
              );
            requestAnimationFrame(() =>
              requestAnimationFrame(() =>
                (row(fromId) ?? row(intoId))?.focus(),
              ),
            );
          }}
        />
      )}
    </LibraryContext.Provider>
  );
}
