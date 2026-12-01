"use client";

/**
 * The row menu (right-click, Shift+F10, the Menu key) for documents and
 * folders. The desktop shell can show the same items in a native menu
 * (`Menu.popup`, UX §2.5) from `itemMenuEntries`; the web library and the
 * harness render this one. Closing it returns focus to the row (plan §5.6).
 * On a phone the same entries open as a sheet of 48 px rows, opened from
 * the row's ⋯ (phones and tablets §5.2, M21).
 */
import { useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { t } from "@/lib/i18n/t-core";
import { entryTitle, pinnedEntries } from "@/lib/library/tree-rows";
import type {
  LibraryIndexSnapshot,
  LibraryItemRef,
} from "@/lib/platform/document-index";
import { isMac } from "@/lib/shortcuts";

import {
  type LibraryActions,
  type LibraryFileActions,
  useLibrary,
} from "./library-context";
import { LibrarySurface } from "./library-surface";

/** A pointer position or the row element. */
export type MenuAnchor = HTMLElement | { x: number; y: number };

export interface ItemMenuEntry {
  id: string;
  label: string;
  /** Shown as a hint; the tree binds the keys. */
  shortcut?: string;
  destructive?: boolean;
  run: () => void;
}

/** The menu for one item, in display order; `null` is a separator. */
export function itemMenuEntries(
  item: LibraryItemRef,
  snapshot: LibraryIndexSnapshot,
  actions: LibraryActions,
  options: {
    pinnedRow: boolean;
    mac: boolean;
    fileActions?: LibraryFileActions | null;
  },
): (ItemMenuEntry | null)[] {
  const { mac } = options;
  const files = options.fileActions ?? null;
  const trash: ItemMenuEntry = {
    id: "trash",
    label: "Move to Trash",
    shortcut: mac ? "⌘⌫" : "Delete",
    destructive: true,
    run: () => actions.trash([item]),
  };
  const rename: ItemMenuEntry = {
    id: "rename",
    label: "Rename",
    shortcut: "F2",
    run: () => actions.startRename(item),
  };
  const moveTo: ItemMenuEntry = {
    id: "move-to",
    label: "Move to…",
    run: () => actions.openMoveTo([item]),
  };
  if (item.kind === "folder") {
    return [
      {
        id: "new-doc",
        label: "New Document",
        run: () => actions.createDocument(item.id),
      },
      {
        id: "new-folder",
        label: "New Folder",
        shortcut: mac ? "⇧⌘N" : "Ctrl+Shift+N",
        run: () => actions.createFolder(item.id),
      },
      ...(files?.importFiles
        ? [
            {
              id: "import",
              label: "Import…",
              run: () => files.importFiles?.(item.id),
            },
          ]
        : []),
      null,
      rename,
      moveTo,
      null,
      trash,
    ];
  }
  const doc = snapshot.items.find((entry) => entry.id === item.id);
  const pinned = pinnedEntries(snapshot);
  const at = pinned.findIndex((entry) => entry.id === item.id);
  const entries: (ItemMenuEntry | null)[] = [
    { id: "open", label: "Open", run: () => actions.open(item.id) },
    {
      id: "open-tab",
      label: "Open in New Tab",
      shortcut: mac ? "⌘↵" : "Ctrl+Enter",
      run: () => actions.open(item.id, "tab"),
    },
    null,
    rename,
    moveTo,
    doc?.pinKey === undefined
      ? { id: "pin", label: "Pin", run: () => actions.pin(item.id) }
      : { id: "unpin", label: "Unpin", run: () => actions.unpin(item.id) },
  ];
  if (options.pinnedRow && at >= 0) {
    if (at > 0) {
      entries.push({
        id: "pin-up",
        label: "Move Up",
        run: () => actions.movePin(item.id, at - 1),
      });
    }
    if (at < pinned.length - 1) {
      entries.push({
        id: "pin-down",
        label: "Move Down",
        run: () => actions.movePin(item.id, at + 1),
      });
    }
  }
  // Copy Link to Document (search-linking §4.2): pasted into another
  // document it becomes a link to this one. Only hosts with links offer it.
  if (doc?.linkKey && files?.copyDocumentLink) {
    const copy = files.copyDocumentLink;
    entries.push(null, {
      id: "copy-link",
      label: "Copy Link to Document",
      run: () => copy(item.id),
    });
  }
  const fileEntries: ItemMenuEntry[] = [];
  if (files?.exportDocument) {
    const exportAs = files.exportDocument;
    fileEntries.push(
      {
        id: "export-md",
        label: "Export as Markdown…",
        run: () => exportAs(item.id, "md"),
      },
      {
        id: "export-html",
        label: t("menus.library.exportHtml", "Export as Web Page…"),
        run: () => exportAs(item.id, "html"),
      },
      {
        id: "export-tinydoc",
        label: "Export as TinyDocy Document…",
        run: () => exportAs(item.id, "tinydoc"),
      },
    );
  }
  if (files?.copyMarkdown) {
    const copy = files.copyMarkdown;
    fileEntries.push({
      id: "copy-markdown",
      label: t("menus.library.copyMarkdown", "Copy as Markdown"),
      run: () => copy(item.id),
    });
  }
  if (files?.shareDocument) {
    const share = files.shareDocument;
    fileEntries.push({
      id: "share",
      label: t("menus.library.share", "Share…"),
      run: () => share(item.id),
    });
  }
  if (files?.revealBackup) {
    const reveal = files.revealBackup;
    fileEntries.push({
      id: "reveal-backup",
      label: reveal.label,
      run: () => reveal.run(item.id),
    });
  }
  if (files?.openSnapshots) {
    const open = files.openSnapshots;
    fileEntries.push({
      id: "snapshots",
      label: "Daily Snapshots…",
      run: () => open(item.id),
    });
  }
  if (files?.openVersions) {
    const open = files.openVersions;
    fileEntries.push({
      id: "versions",
      label: "Version History…",
      run: () => open(item.id),
    });
  }
  if (fileEntries.length > 0) entries.push(null, ...fileEntries);
  entries.push(null, trash);
  return entries;
}

function anchorFor(anchor: MenuAnchor) {
  if (anchor instanceof HTMLElement) return anchor;
  const { x, y } = anchor;
  return {
    getBoundingClientRect: () =>
      DOMRect.fromRect({ x, y, width: 0, height: 0 }),
  };
}

/** Entries that move focus themselves (a field, a dialog, the editor). */
const MOVES_FOCUS = new Set([
  "open",
  "snapshots",
  "versions",
  "rename",
  "move-to",
  "new-doc",
  "new-folder",
]);

export function ItemMenu({
  item,
  anchor,
  pinned,
  extra,
  onClose,
}: {
  item: LibraryItemRef;
  anchor: MenuAnchor;
  pinned: boolean;
  /** The list's own entries, put before Move to Trash. */
  extra?: readonly ItemMenuEntry[];
  /** `keepFocus`: the chosen entry moves focus itself. */
  onClose: (keepFocus: boolean) => void;
}) {
  const { snapshot, actions, fileActions, phone } = useLibrary();
  let entries = itemMenuEntries(item, snapshot, actions, {
    pinnedRow: pinned,
    mac: isMac(),
    fileActions,
  });
  if (extra && extra.length > 0) {
    // Before the separator that precedes Move to Trash.
    entries.splice(entries.length - 2, 0, ...extra);
  }
  // Phones have no in-app tabs (phones and tablets §4.2).
  if (phone) entries = entries.filter((entry) => entry?.id !== "open-tab");
  return (
    <EntryMenu
      entries={entries}
      anchor={anchor}
      movesFocus={(entry) => MOVES_FOCUS.has(entry.id)}
      onClose={onClose}
      sheetTitle={phone ? itemName(item, snapshot) : undefined}
    />
  );
}

/** The item's name, the phone sheet's title. */
function itemName(
  item: LibraryItemRef,
  snapshot: LibraryIndexSnapshot,
): string {
  if (item.kind === "folder") {
    return snapshot.folders.find((folder) => folder.id === item.id)?.name ?? "";
  }
  const doc = snapshot.items.find((entry) => entry.id === item.id);
  return doc ? entryTitle(doc) : "";
}

/**
 * A menu of entries at a row or a pointer position; Item, Trash and tag
 * rows share it. Choosing runs the entry a frame after the menu lets go of
 * focus.
 */
export function EntryMenu({
  entries,
  anchor,
  movesFocus,
  onClose,
  sheetTitle,
}: {
  entries: readonly (ItemMenuEntry | null)[];
  anchor: MenuAnchor;
  /** The entry moves focus itself, so closing must not restore it. */
  movesFocus: (entry: ItemMenuEntry) => boolean;
  /** `keepFocus`: the chosen entry moves focus itself. */
  onClose: (keepFocus: boolean) => void;
  /** Set on a phone: the entries open as a sheet with this title. */
  sheetTitle?: string;
}) {
  const [open, setOpen] = useState(true);
  const chosen = useRef<ItemMenuEntry | null>(null);
  const settled = useRef(false);
  // The menu closes on a choice and on Esc or an outside click, in either
  // order: settle once, a frame later, so the menu has let go of focus.
  const settle = () => {
    if (settled.current) return;
    settled.current = true;
    setOpen(false);
    requestAnimationFrame(() => {
      const entry = chosen.current;
      onClose(entry ? movesFocus(entry) : false);
      entry?.run();
    });
  };
  if (sheetTitle !== undefined) {
    return open ? (
      <LibrarySurface
        phone
        keyboard={false}
        title={<bdi dir="auto">{sheetTitle || "Actions"}</bdi>}
        className="lib-action-sheet"
        onClose={settle}
      >
        <div className="lib-action-list">
          {entries.map((entry, at) =>
            entry ? (
              <button
                key={entry.id}
                type="button"
                className="lib-action"
                data-variant={entry.destructive ? "destructive" : undefined}
                data-menu-id={entry.id}
                onClick={() => {
                  chosen.current = entry;
                  settle();
                }}
              >
                {entry.label}
              </button>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity
              <hr key={`sep-${at}`} className="lib-action-sep" />
            ),
          )}
        </div>
      </LibrarySurface>
    ) : null;
  }
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (!next) settle();
      }}
    >
      <DropdownMenuContent
        anchor={anchorFor(anchor)}
        align="start"
        className="lib-menu"
        aria-label="Actions"
      >
        {entries.map((entry, at) =>
          entry ? (
            <DropdownMenuItem
              key={entry.id}
              variant={entry.destructive ? "destructive" : "default"}
              onClick={() => {
                chosen.current = entry;
                settle();
              }}
              data-menu-id={entry.id}
            >
              {entry.label}
              {entry.shortcut ? (
                <DropdownMenuShortcut>{entry.shortcut}</DropdownMenuShortcut>
              ) : null}
            </DropdownMenuItem>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity
            <DropdownMenuSeparator key={`sep-${at}`} />
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
