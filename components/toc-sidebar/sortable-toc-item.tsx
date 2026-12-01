"use client";

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { memo, type RefObject } from "react";

import { dndSortableAttributes } from "@/lib/i18n/registry-labels";
import { t } from "@/lib/i18n/t-core";
import { ChevronRightIcon, GripVerticalIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

import { OutlineRowMenu, type OutlineRowMenuProps } from "./outline-row-menu";
import {
  type OutlineRowStore,
  type TocItem,
  useOutlineRow,
} from "./outline-rows";

export interface SortableTocItemProps {
  id: string;
  rows: OutlineRowStore;
  activeRef: RefObject<HTMLButtonElement | null>;
  onToggleFold: (id: string) => void;
  onClick: (item: TocItem) => void;
  /** Touch organise (M22): the row's ⋯ menu; absent when the flag is off. */
  rowMenu?: Pick<OutlineRowMenuProps, "canMove" | "onMove">;
}

/**
 * One outline row. Its props never change while the outline is up; it
 * reads what it shows from the row store, so a heading's change
 * re-renders only its own row (`outline-rows.ts`).
 */
export const SortableTocItem = memo(function SortableTocItem({
  id,
  rows,
  activeRef,
  onToggleFold,
  onClick,
  rowMenu,
}: SortableTocItemProps) {
  const row = useOutlineRow(rows, id);
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
    isSorting,
    isOver,
    activeIndex,
    index,
  } = useSortable({
    id,
    disabled: row?.isTitle ?? false,
    attributes: dndSortableAttributes(),
  });
  if (!row) return null;
  const { item, idx, isTitle, isFoldable, isFolded, isDimmed, isPreviewMatch } =
    row;

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  const showIndicatorAbove = isOver && isSorting && activeIndex > index;
  const showIndicatorBelow = isOver && isSorting && activeIndex < index;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "toc-sidebar-item-row",
        item.level === 1 && idx > 0 && "toc-sidebar-item-row--h1",
        isDragging && "toc-sidebar-item-row--dragging",
        showIndicatorAbove && "toc-sidebar-item-row--indicator-above",
        showIndicatorBelow && "toc-sidebar-item-row--indicator-below",
      )}
      role="treeitem"
      tabIndex={0}
      aria-selected={Boolean(item.isActive)}
      aria-level={item.level}
      aria-expanded={isFoldable ? !isFolded : undefined}
      data-level={item.level}
      data-toc-id={item.id}
    >
      {!isTitle && (
        <span
          className="toc-sidebar-drag-handle"
          {...attributes}
          {...listeners}
          role="button"
          tabIndex={0}
          aria-label={t("core.toc.drag", "Drag to reorder")}
        >
          <GripVerticalIcon size={12} />
        </span>
      )}
      {isFoldable ? (
        <button
          type="button"
          className={cn(
            "toc-sidebar-fold-toggle",
            isFolded && "toc-sidebar-fold-toggle--folded",
          )}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFold(item.id);
          }}
          aria-label={
            isFolded
              ? t("core.toc.expand", "Expand section")
              : t("core.toc.collapse", "Collapse section")
          }
        >
          <ChevronRightIcon className="toc-sidebar-fold-icon" />
        </button>
      ) : (
        <span className="toc-sidebar-fold-spacer" />
      )}
      <button
        type="button"
        ref={item.isActive ? activeRef : undefined}
        className={cn(
          "toc-sidebar-item",
          item.isActive && "toc-sidebar-item--active",
          item.isScrolledOver && "toc-sidebar-item--scrolled",
          isDimmed && "toc-sidebar-item--dimmed",
          isPreviewMatch && "toc-sidebar-item--preview-match",
        )}
        style={{ paddingLeft: `${(item.level - 1) * 12}px` }}
        onClick={() => onClick(item)}
      >
        {/* Each title in its own direction, aligned to the interface's
            start (languages design §4.6). */}
        <bdi>{item.textContent}</bdi>
      </button>
      {process.env.NEXT_PUBLIC_TOUCH_ORGANISE === "1" && rowMenu && !isTitle ? (
        <OutlineRowMenu
          id={item.id}
          title={item.textContent}
          foldable={isFoldable}
          folded={isFolded}
          onToggleFold={onToggleFold}
          {...rowMenu}
        />
      ) : null}
    </div>
  );
});
