"use client";

/**
 * My documents on a phone (phones and tablets §4.2, §4.5, §5.2, M21): one
 * thing at a time.
 *
 * - **Header:** on the home, ☰ (the drawer), the title, 🔍 (Quick Open as a
 *   full-screen sheet) and ⛁ (the storage card as a sheet). In a list or a
 *   document, ‹ Back instead of ☰; a document's title is a button that
 *   renames it, and ⋯ holds its menu and the storage card.
 * - **Home:** Recent, Pinned, then the Library's folders (drill-in rows) and
 *   documents, each a 48 px row with a 44 px ⋯ that opens its menu as a
 *   sheet. Rows are buttons, never links, and don't select or call out on a
 *   long press.
 * - **[ + New ]:** a 56 px floating button on the home only, above the
 *   safe area, never over the editor.
 *
 * The rows come from `buildListRows`, so their order and dates match the
 * wide list's saved choices for each place.
 */
import { type ReactNode, type Ref, useMemo, useRef, useState } from "react";

import {
  type LibraryPlace,
  useLibrary,
} from "@/components/library/library-context";
import { LibrarySurface } from "@/components/library/library-surface";
import { formatListDate } from "@/components/library/list-row";
import { Button } from "@/components/ui/button";
import {
  ArchiveRestoreIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  DatabaseIcon,
  FileTextIcon,
  FolderIcon,
  MenuIcon,
  MoreHorizontalIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
} from "@/lib/icons";
import { buildListRows, type ListRow } from "@/lib/library/list-rows";
import { resolveListView } from "@/lib/library/list-view";
import { entryTitle } from "@/lib/library/tree-rows";
import type {
  LibraryIndexSnapshot,
  TrashedItem,
} from "@/lib/platform/document-index";

/** Recent rows on the home before "All recent". */
export const PHONE_RECENT = 5;

const NO_FILTER = { text: "", tagIds: [] } as const;

type ItemRow = Extract<ListRow, { kind: "doc" | "folder" }>;

/** The place's rows, groups dropped (a phone list has no group headers). */
export function phoneRows(
  snapshot: LibraryIndexSnapshot,
  place: LibraryPlace,
  now: number,
): ItemRow[] {
  const { rows } = buildListRows({
    snapshot,
    place,
    prefs: resolveListView(place, snapshot.listViews),
    filter: NO_FILTER,
    now,
  });
  return rows.filter(
    (row): row is ItemRow => row.kind === "doc" || row.kind === "folder",
  );
}

// ---------------------------------------------------------------------------
// Header

export type PhoneHeaderProps = {
  title: string;
  /** Home shows ☰; anywhere else ‹ Back. */
  home: boolean;
  onMenu: () => void;
  menuOpen: boolean;
  /** ☰: focus comes back here when the drawer closes. */
  menuRef?: Ref<HTMLButtonElement>;
  onBack: () => void;
  /** The storage card (⛁); in a document it lives in ⋯ instead. */
  onStorage?: () => void;
  storageWarning?: string;
  onSearch?: () => void;
  /** A document: the title renames it. */
  onRename?: () => void;
  /** A document's ⋯. */
  onMore?: (anchor: HTMLElement) => void;
  /** Buttons before ⋯ (Share, M24). */
  actions?: ReactNode;
};

export function PhoneHeader({
  title,
  home,
  onMenu,
  menuOpen,
  menuRef,
  onBack,
  onStorage,
  storageWarning,
  onSearch,
  onRename,
  onMore,
  actions,
}: PhoneHeaderProps) {
  return (
    <header className="lw-bar lwp-bar">
      {home ? (
        <button
          type="button"
          ref={menuRef}
          className="lwp-icon"
          aria-label="Show sidebar"
          aria-expanded={menuOpen}
          onClick={onMenu}
        >
          <MenuIcon aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          className="lwp-icon"
          aria-label="Back"
          onClick={onBack}
        >
          <ChevronLeftIcon aria-hidden="true" className="lwp-flip" />
        </button>
      )}
      {onRename ? (
        <button
          type="button"
          className="lw-bar-title lwp-title lwp-title-button"
          // Starts with the visible title (WCAG 2.5.3, label in name).
          aria-label={`${title}, Rename`}
          onClick={onRename}
        >
          <bdi dir="auto">{title}</bdi>
        </button>
      ) : home ? (
        <h1 className="lw-bar-title lwp-title">{title}</h1>
      ) : (
        <span className="lw-bar-title lwp-title" dir="auto">
          {title}
        </span>
      )}
      {onSearch ? (
        <button
          type="button"
          className="lwp-icon"
          aria-label="Search"
          onClick={onSearch}
        >
          <SearchIcon aria-hidden="true" />
        </button>
      ) : null}
      {actions}
      {onStorage ? (
        <button
          type="button"
          className="lwp-icon"
          data-testid="browser-chip"
          aria-label={
            storageWarning
              ? `Stored in this browser, ${storageWarning}`
              : "Stored in this browser"
          }
          onClick={onStorage}
        >
          <DatabaseIcon aria-hidden="true" />
          {storageWarning ? (
            <span className="lwp-warning-dot" aria-hidden="true" />
          ) : null}
        </button>
      ) : null}
      {onMore ? (
        <button
          type="button"
          className="lwp-icon"
          aria-label="Document actions"
          onClick={(event) => onMore(event.currentTarget)}
        >
          <MoreHorizontalIcon aria-hidden="true" />
        </button>
      ) : null}
    </header>
  );
}

// ---------------------------------------------------------------------------
// Rows

function RowView({
  row,
  now,
  pinned,
}: {
  row: ItemRow;
  now: number;
  pinned?: boolean;
}) {
  const { actions } = useLibrary();
  const ref =
    row.kind === "doc"
      ? ({ kind: "doc", id: row.id } as const)
      : ({ kind: "folder", id: row.id } as const);
  const label = row.kind === "doc" ? row.title : row.name;
  return (
    <li className="lwp-row" data-key={row.key}>
      <button
        type="button"
        className="lwp-open"
        onClick={() =>
          row.kind === "doc"
            ? actions.open(row.id)
            : actions.openPlace({ kind: "folder", id: row.id })
        }
      >
        {row.kind === "folder" ? (
          <FolderIcon aria-hidden="true" />
        ) : (
          <FileTextIcon aria-hidden="true" />
        )}
        <bdi className="lwp-label" dir="auto">
          {label}
        </bdi>
        <span className="lwp-meta">
          {row.kind === "folder" ? (
            <ChevronRightIcon
              aria-hidden="true"
              className="lwp-chevron lwp-flip"
            />
          ) : pinned ? (
            <PinIcon aria-label="Pinned" />
          ) : (
            formatListDate(row.date, now)
          )}
        </span>
      </button>
      <button
        type="button"
        className="lwp-icon lwp-more"
        aria-label={`More for ${label}`}
        onClick={(event) =>
          actions.openMenu(ref, event.currentTarget, pinned ?? false)
        }
      >
        <MoreHorizontalIcon aria-hidden="true" />
      </button>
    </li>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="lwp-section" aria-labelledby={id}>
      <h2 id={id} className="lwp-section-title">
        {title}
      </h2>
      <ul className="lwp-list">{children}</ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Home and lists

/** The library home on a phone: Recent, Pinned, then the Library. */
export function PhoneHome({ top }: { top?: ReactNode }) {
  const { snapshot, actions } = useLibrary();
  // The dates' "today", taken once per mount (a phone list is short-lived).
  const [now] = useState(Date.now);
  const recent = useMemo(
    () => phoneRows(snapshot, { kind: "recent" }, now),
    [snapshot, now],
  );
  const pinned = useMemo(
    () => phoneRows(snapshot, { kind: "pinned" }, now),
    [snapshot, now],
  );
  const library = useMemo(
    () => phoneRows(snapshot, { kind: "library" }, now),
    [snapshot, now],
  );
  return (
    <div className="lwp-home">
      {top}
      {recent.length > 0 ? (
        <Section id="lwp-recent" title="Recent">
          {recent.slice(0, PHONE_RECENT).map((row) => (
            <RowView key={row.key} row={row} now={now} />
          ))}
          {recent.length > PHONE_RECENT ? (
            <li className="lwp-row">
              <button
                type="button"
                className="lwp-open lwp-all"
                onClick={() => actions.openPlace({ kind: "recent" })}
              >
                <span className="lwp-label">All recent</span>
                <span className="lwp-meta">
                  <ChevronRightIcon aria-hidden="true" className="lwp-flip" />
                </span>
              </button>
            </li>
          ) : null}
        </Section>
      ) : null}
      {pinned.length > 0 ? (
        <Section id="lwp-pinned" title="Pinned">
          {pinned.map((row) => (
            <RowView key={row.key} row={row} now={now} pinned />
          ))}
        </Section>
      ) : null}
      <Section id="lwp-library" title="Library">
        {library.map((row) => (
          <RowView key={row.key} row={row} now={now} />
        ))}
      </Section>
    </div>
  );
}

/** A list on a phone: a folder (drill-in), a tag, Recent, Pinned, Library. */
export function PhonePlace({ place }: { place: LibraryPlace }) {
  const { snapshot } = useLibrary();
  const [now] = useState(Date.now);
  const rows = useMemo(
    () => phoneRows(snapshot, place, now),
    [snapshot, place, now],
  );
  if (rows.length === 0) {
    return <p className="lwp-empty">Nothing here yet.</p>;
  }
  return (
    <ul className="lwp-list lwp-place">
      {rows.map((row) => (
        <RowView
          key={row.key}
          row={row}
          now={now}
          pinned={place.kind === "pinned"}
        />
      ))}
    </ul>
  );
}

function trashedName(item: TrashedItem): string {
  return item.kind === "folder" ? item.name : entryTitle(item);
}

/** Trash on a phone: each row has Restore (44 px). */
export function PhoneTrash() {
  const { snapshot, actions } = useLibrary();
  const [now] = useState(Date.now);
  const items = useMemo(
    () => [...snapshot.trash].sort((a, b) => b.trashedAt - a.trashedAt),
    [snapshot.trash],
  );
  if (items.length === 0) {
    return <p className="lwp-empty">Trash is empty.</p>;
  }
  return (
    <ul className="lwp-list lwp-place">
      {items.map((item) => (
        <li key={`${item.kind}:${item.id}`} className="lwp-row">
          <span className="lwp-open lwp-static">
            {item.kind === "folder" ? (
              <FolderIcon aria-hidden="true" />
            ) : (
              <FileTextIcon aria-hidden="true" />
            )}
            <bdi className="lwp-label" dir="auto">
              {trashedName(item)}
            </bdi>
            <span className="lwp-meta">
              {formatListDate(item.trashedAt, now)}
            </span>
          </span>
          <button
            type="button"
            className="lwp-icon lwp-more"
            aria-label={`Restore ${trashedName(item)}`}
            onClick={() => actions.restoreTrashed([item])}
          >
            <ArchiveRestoreIcon aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** [ + New ] (§4.2): the home only, above the safe area. */
export function NewFab({ onCreate }: { onCreate: () => void }) {
  return (
    <button type="button" className="lwp-fab" onClick={onCreate}>
      <PlusIcon aria-hidden="true" />
      New
      <span className="sr-only"> document</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Sheets

/** Rename the open document (the header's title, details §2.3). */
export function RenameSheet({
  title,
  onRename,
  onClose,
}: {
  title: string;
  onRename: (title: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(title);
  const field = useRef<HTMLInputElement>(null);
  const save = () => {
    const next = value.trim();
    if (next && next !== title) onRename(next);
    onClose();
  };
  return (
    <LibrarySurface
      phone
      title="Rename"
      className="lwp-rename"
      initialFocus={field}
      onClose={onClose}
    >
      <form
        className="lwp-sheet-body"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <input
          ref={field}
          className="lwp-field"
          aria-label="Title"
          dir="auto"
          value={value}
          autoCapitalize="sentences"
          enterKeyHint="done"
          onChange={(event) => setValue(event.target.value)}
        />
        <div className="lwp-sheet-actions">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">Rename</Button>
        </div>
      </form>
    </LibrarySurface>
  );
}

/** The storage card as a sheet (§3.3: the chip's popover becomes a sheet). */
export function StorageSheet({
  card,
  onClose,
}: {
  card: ReactNode;
  onClose: () => void;
}) {
  return (
    <LibrarySurface
      phone
      keyboard={false}
      title="Stored in this browser"
      className="lwp-storage"
      onClose={onClose}
    >
      <div className="lwp-sheet-body lw-chip-popover">{card}</div>
    </LibrarySurface>
  );
}

/** The drawer's head on a phone: its title and a 44 px close button. */
export function DrawerHead({
  onClose,
  children,
}: {
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="lwp-drawer-head">
      {children}
      <button
        type="button"
        className="lwp-icon"
        aria-label="Hide sidebar"
        onClick={onClose}
      >
        <CloseIcon aria-hidden="true" />
      </button>
    </div>
  );
}

/** The drawer's Storage row (§4.2: Storage sits in the drawer on phones). */
export function DrawerStorageRow({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      className="lib-item lwp-drawer-storage"
      onClick={onOpen}
    >
      <DatabaseIcon aria-hidden="true" />
      <span className="lib-label">Storage</span>
    </button>
  );
}
