"use client";

import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragMoveEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  type SensorDescriptor,
  type SensorOptions,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type { Editor } from "@tiptap/core";
import type { TableOfContentData } from "@tiptap/extension-table-of-contents";
import {
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import {
  type OutlineRow,
  OutlineRowStore,
  type TocItem,
} from "@/components/toc-sidebar/outline-rows";
import {
  SortableTocItem,
  type SortableTocItemProps,
} from "@/components/toc-sidebar/sortable-toc-item";
import { computeSection, findAllSections } from "@/extensions/shared";
import { announceLater } from "@/lib/announce-later";
import { moveSection } from "@/lib/editor-utils";
import { goToHeading } from "@/lib/heading-navigation";
import { dndInstructions } from "@/lib/i18n/registry-labels";
import { t } from "@/lib/i18n/t-core";
import { pressToDragSensor } from "@/lib/press-drag-sensor";
import { cn } from "@/lib/utils";

import { sectionStep } from "./section-step";

import "./toc-sidebar.scss";

const LEVEL_STEP_PX = 30;

/**
 * Touch organise (phones and tablets §5.4, M22; `NEXT_PUBLIC_TOUCH_ORGANISE`,
 * dark by default): each row gets a ⋯ menu, and a finger drags a row only
 * after a 250 ms press within 5 px, so a swipe scrolls the outline. Read
 * inline, so a build without it drops the code.
 */
const TOUCH_ORGANISE = process.env.NEXT_PUBLIC_TOUCH_ORGANISE === "1";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Scrolls the outline's own box so `row` shows, as `block: "nearest"`
 * would. `scrollIntoView` also scrolls every ancestor, which would move
 * the page a heading jump has just positioned (and restart its settle).
 */
function revealRow(list: HTMLElement, row: HTMLElement) {
  const box = list.getBoundingClientRect();
  const { top, bottom } = row.getBoundingClientRect();
  if (top < box.top) list.scrollTop -= box.top - top;
  else if (bottom > box.bottom) list.scrollTop += bottom - box.bottom;
}

/**
 * The visible ids, as the same array while they are unchanged, so the
 * dnd-kit tree (`OutlineDnd`) re-renders only when the list does.
 */
function useStableIds(visible: TableOfContentData): string[] {
  const ref = useRef<string[]>([]);
  const ids = visible.map((item) => item.id);
  const previous = ref.current;
  if (
    ids.length !== previous.length ||
    ids.some((id, index) => id !== previous[index])
  )
    ref.current = ids;
  return ref.current;
}

type DragGhost = { text: string; level: number } | null;

interface OutlineDndProps {
  ids: string[];
  rows: OutlineRowStore;
  activeRef: RefObject<HTMLButtonElement | null>;
  ghost: DragGhost;
  onToggleFold: (id: string) => void;
  onClick: (item: TocItem) => void;
  onDragStart: (event: DragStartEvent) => void;
  onDragMove: (event: DragMoveEvent) => void;
  onDragEnd: (event: DragEndEvent) => void;
  onDragCancel: () => void;
  announcements: Announcements;
  /** Touch organise (M22): each row's ⋯ menu; absent with the flag off. */
  rowMenu?: SortableTocItemProps["rowMenu"];
}

/**
 * The sortable list. `DndContext` gives every draggable a new `transform`
 * object on each of its renders, which re-renders every row whatever its
 * props, so this tree is memoized on props that change only with the list
 * of ids or a drag; rows get their data from `rows` (spike B0, LD1).
 */
const OutlineDnd = memo(function OutlineDnd({
  ids,
  rows,
  activeRef,
  ghost,
  onToggleFold,
  onClick,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
  announcements,
  rowMenu,
}: OutlineDndProps) {
  // Touch organise picks the activation per gesture: a finger drags after
  // a press (`pressToDragSensor`), a mouse after 5 px. Chosen at build
  // time, so a build without the flag keeps the plain `PointerSensor`.
  const sensors = useMemo<SensorDescriptor<SensorOptions>[]>(
    () => [
      {
        sensor: TOUCH_ORGANISE ? pressToDragSensor() : PointerSensor,
        options: { activationConstraint: { distance: 5 } },
      },
      {
        sensor: KeyboardSensor,
        options: { coordinateGetter: sortableKeyboardCoordinates },
      },
    ],
    [],
  );

  const accessibility = useMemo(
    () => ({ announcements, screenReaderInstructions: dndInstructions() }),
    [announcements],
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
      accessibility={accessibility}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div className="toc-sidebar-items" role="tree">
          {ids.map((id) => (
            <SortableTocItem
              key={id}
              id={id}
              rows={rows}
              activeRef={activeRef}
              onToggleFold={onToggleFold}
              onClick={onClick}
              rowMenu={rowMenu}
            />
          ))}
        </div>
      </SortableContext>
      {typeof document !== "undefined" &&
        createPortal(
          <DragOverlay>
            {ghost ? (
              <div
                className={cn(
                  "toc-sidebar-drag-ghost",
                  `toc-sidebar-drag-ghost--h${ghost.level}`,
                )}
              >
                <span className="toc-sidebar-drag-ghost-badge">
                  {/* The heading-level glyph (H1–H6) reads the same in every language. */}
                  {`H${ghost.level}`}
                </span>
                <bdi className="toc-sidebar-drag-ghost-text">{ghost.text}</bdi>
              </div>
            ) : null}
          </DragOverlay>,
          document.body,
        )}
    </DndContext>
  );
});

interface TocSidebarProps {
  items: TableOfContentData;
  editor: Editor | null;
  foldedIds: Set<string>;
  onToggleFold: (id: string) => void;
  filteredIds?: Set<string>;
  previewMatchIds?: Set<string>;
  /** Called after a heading pick has set the selection (the overlay closes). */
  onNavigate?: () => void;
}

export function filterItemsByFoldState(
  items: TableOfContentData,
  foldedIds: Set<string>,
): { visible: TableOfContentData; foldableIds: Set<string> } {
  const visible: TableOfContentData = [];
  const foldableIds = new Set<string>();
  // The title never folds. A heading without an id (stored without one)
  // is never listed: dnd-kit throws on a null sortable id.
  const title = items[0];
  items = items.filter((item) => item.id);

  for (let i = 0; i < items.length; i++) {
    if (items[i] === title) continue;
    const next = items[i + 1];
    if (next && next.level > items[i].level) {
      foldableIds.add(items[i].id);
    }
  }

  const foldStack: number[] = [];

  for (const item of items) {
    while (
      foldStack.length > 0 &&
      item.level <= foldStack[foldStack.length - 1]
    ) {
      foldStack.pop();
    }

    if (foldStack.length > 0) continue;

    visible.push(item);

    if (foldedIds.has(item.id)) {
      foldStack.push(item.level);
    }
  }

  return { visible, foldableIds };
}

export function TocSidebar({
  items,
  editor,
  foldedIds,
  onToggleFold,
  filteredIds,
  previewMatchIds,
  onNavigate,
}: TocSidebarProps) {
  const isFiltering = filteredIds != null;
  const isPreviewing = previewMatchIds != null;
  const activeRef = useRef<HTMLButtonElement>(null);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [displayLevel, setDisplayLevel] = useState<number | null>(null);
  const displayLevelRef = useRef<number | null>(null);
  const offsetLeftRef = useRef(0);
  const activeItemRef = useRef<TableOfContentData[number] | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const activeHeadingId = items.find((item) => item.isActive)?.id;

  // The outline follows the page: on open, and whenever the active heading
  // changes (a heading jump, the Continue chip, scrolling), its row is kept
  // in view. Not while a row is being dragged, nor when a drop ends.
  // The rows update from their store after this commit, so the newly
  // active row holds `activeRef` a frame later.
  useEffect(() => {
    if (activeHeadingId == null) return;
    const frame = requestAnimationFrame(() => {
      const list = listRef.current;
      const row = activeRef.current;
      if (activeItemRef.current || !list || !row) return;
      revealRow(list, row);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeHeadingId]);

  const { visible, foldableIds } = useMemo(
    () => filterItemsByFoldState(items, foldedIds),
    [items, foldedIds],
  );

  // What each row shows, staged for this render and announced to the
  // changed rows once it commits (`outline-rows.ts`).
  const [rows] = useState(() => new OutlineRowStore());
  const titleId = items[0]?.id;
  const rowData = useMemo(() => {
    const map = new Map<string, OutlineRow>();
    visible.forEach((item, idx) => {
      map.set(item.id, {
        item,
        idx,
        isTitle: item.id === titleId,
        isFoldable: foldableIds.has(item.id),
        isFolded: foldedIds.has(item.id),
        isDimmed: isFiltering && !filteredIds?.has(item.id),
        isPreviewMatch: isPreviewing && Boolean(previewMatchIds?.has(item.id)),
      });
    });
    return map;
  }, [
    visible,
    titleId,
    foldableIds,
    foldedIds,
    isFiltering,
    filteredIds,
    isPreviewing,
    previewMatchIds,
  ]);
  rows.stage(rowData);
  useLayoutEffect(() => rows.flush(rowData), [rows, rowData]);

  // A moved row is re-rendered in its new place once the outline rebuilds
  // (up to 250 ms later), and moving a focused node drops its focus: put
  // it back on the row's ⋯, so repeated moves stay quick (§5.4).
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (!TOUCH_ORGANISE) return;
    const id = refocus.current;
    // Once: the first rebuild after the move, never a later one (it would
    // pull focus back from wherever the writer went since).
    refocus.current = null;
    if (!id) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    listRef.current
      ?.querySelector<HTMLElement>(
        `[data-toc-id="${CSS.escape(id)}"] .toc-sidebar-row-menu`,
      )
      ?.focus({ preventScroll: true });
  }, [visible]);

  const rowMenu = useMemo(
    () =>
      TOUCH_ORGANISE
        ? {
            // Read-only (a deleted document, reading mode): no moves.
            canMove: (id: string) => {
              const doc = editor?.isEditable ? editor.state.doc : null;
              return {
                up: Boolean(doc && sectionStep(doc, id, "up")),
                down: Boolean(doc && sectionStep(doc, id, "down")),
              };
            },
            onMove: (id: string, direction: "up" | "down", title: string) => {
              if (!editor?.isEditable) return;
              const step = sectionStep(editor.state.doc, id, direction);
              if (!step) return;
              moveSection(editor.view, step.from, step.to, step.target);
              refocus.current = id;
              announceLater(
                `Moved “${title}” ${direction === "up" ? "above" : "below"} “${step.past}”.`,
                { done: true },
              );
            },
          }
        : undefined,
    [editor],
  );

  const sortableIds = useStableIds(visible);

  // The handlers below keep one identity, so the dnd-kit tree doesn't
  // re-render with every outline change; they read the latest values here.
  const latest = useRef({ visible, editor, onNavigate });
  useLayoutEffect(() => {
    latest.current = { visible, editor, onNavigate };
  });

  const handleClick = useCallback((item: TableOfContentData[number]) => {
    // Items only refresh when the outline changes, so their positions and
    // DOM nodes can trail edits: the heading is found by id. The outline
    // centres it (`d92c64a`); the Continue chip uses the top.
    const { editor: current, onNavigate: navigated } = latest.current;
    if (!current || !goToHeading(current, item.id, "center")) return;
    navigated?.();
  }, []);

  const handleDragStart = useCallback(({ active }: DragStartEvent) => {
    const item = latest.current.visible.find((v) => v.id === active.id) ?? null;
    activeItemRef.current = item;
    setActiveId(active.id as string);
    const level = item?.level ?? null;
    setDisplayLevel(level);
    displayLevelRef.current = level;
    offsetLeftRef.current = 0;
  }, []);

  const handleDragMove = useCallback(({ delta }: DragMoveEvent) => {
    offsetLeftRef.current = delta.x;
    const item = activeItemRef.current;
    if (!item) return;
    const newLevel = clamp(
      item.level + Math.round(delta.x / LEVEL_STEP_PX),
      1,
      6,
    );
    displayLevelRef.current = newLevel;
    setDisplayLevel((prev) => (prev === newLevel ? prev : newLevel));
  }, []);

  const handleDragEnd = useCallback(({ active, over }: DragEndEvent) => {
    const draggedId = active.id as string;
    const overId = over?.id as string | undefined;
    const deltaX = offsetLeftRef.current;

    setActiveId(null);
    setDisplayLevel(null);
    offsetLeftRef.current = 0;
    activeItemRef.current = null;

    const { editor, visible } = latest.current;
    if (!editor || !overId) return;

    const doc = editor.state.doc;
    const sections = findAllSections(doc);
    const activeSection = sections.find((s) => s.id === draggedId);
    if (!activeSection) return;

    const { from: sectionFrom, to: sectionTo } = computeSection(
      doc,
      activeSection.pos,
      activeSection.level,
      activeSection.childIndex,
    );

    const targetLevel = clamp(
      activeSection.level + Math.round(deltaX / LEVEL_STEP_PX),
      1,
      6,
    );

    const levelChanged = targetLevel !== activeSection.level;
    const positionChanged = draggedId !== overId;

    if (!positionChanged && !levelChanged) return;

    let targetPos: number;
    if (!positionChanged) {
      targetPos = sectionFrom;
    } else {
      const overSection = sections.find((s) => s.id === overId);
      if (!overSection) return;

      const activeIdx = visible.findIndex((v) => v.id === draggedId);
      const overIdx = visible.findIndex((v) => v.id === overId);

      if (overIdx > activeIdx) {
        const { to } = computeSection(
          doc,
          overSection.pos,
          overSection.level,
          overSection.childIndex,
        );
        targetPos = to;
      } else {
        targetPos = overSection.pos;
      }
    }

    moveSection(
      editor.view,
      sectionFrom,
      sectionTo,
      targetPos,
      levelChanged ? targetLevel : undefined,
    );
  }, []);

  const handleDragCancel = useCallback(() => {
    setActiveId(null);
    setDisplayLevel(null);
    offsetLeftRef.current = 0;
    activeItemRef.current = null;
  }, []);

  const activeItem = activeId ? visible.find((v) => v.id === activeId) : null;
  const ghostText = activeItem?.textContent;
  const ghost = useMemo<DragGhost>(
    () =>
      ghostText !== undefined && displayLevel != null
        ? { text: ghostText, level: displayLevel }
        : null,
    [ghostText, displayLevel],
  );

  // i18n-ignore: straight quotes; copy change needed (the drag announcements quote titles with ")
  const announcements: Announcements = useMemo(
    () => ({
      onDragStart({ active }) {
        const { visible } = latest.current;
        const item = visible.find((v) => v.id === active.id);
        return item
          ? `Picked up heading "${item.textContent}". Current level: H${item.level}.`
          : "";
      },
      onDragOver({ active, over }) {
        const { visible } = latest.current;
        const overItem = over ? visible.find((v) => v.id === over.id) : null;
        const activeItem = visible.find((v) => v.id === active.id);
        if (!overItem || !activeItem) return "";
        return `Over "${overItem.textContent}".`;
      },
      onDragEnd({ active, over }) {
        const item = latest.current.visible.find((v) => v.id === active.id);
        if (!item) return "";
        const level = displayLevelRef.current ?? item.level;
        return over
          ? `Dropped "${item.textContent}" at level H${level}.`
          : `Cancelled dragging "${item.textContent}".`;
      },
      onDragCancel({ active }) {
        const item = latest.current.visible.find((v) => v.id === active.id);
        return item ? `Cancelled dragging "${item.textContent}".` : "";
      },
    }),
    [],
  );

  return (
    <nav
      ref={listRef}
      className="toc-sidebar"
      aria-label={t("core.toc.label", "Document outline")}
    >
      <div className="toc-sidebar-header">{t("core.toc.title", "Outline")}</div>
      {items.length === 0 ? (
        <p className="toc-sidebar-empty">
          {t("core.toc.empty", "Add headings to see an outline")}
        </p>
      ) : (
        <OutlineDnd
          ids={sortableIds}
          rows={rows}
          activeRef={activeRef}
          ghost={ghost}
          onToggleFold={onToggleFold}
          onClick={handleClick}
          onDragStart={handleDragStart}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
          announcements={announcements}
          rowMenu={rowMenu}
        />
      )}
    </nav>
  );
}
