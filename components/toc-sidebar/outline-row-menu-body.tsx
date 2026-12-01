"use client";

import { useId } from "react";

import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuReason,
} from "@/components/ui/dropdown-menu";
import { t } from "@/lib/i18n/t-core";
import { ArrowDownIcon, ArrowUpIcon, ChevronsDownUpIcon } from "@/lib/icons";

/** Same reasons as the registry's `section.moveUp` / `section.moveDown`. */
const EDGE = {
  up: "Already first at this level.",
  down: "Already last at this level.",
} as const;

/** 44 px items on a coarse pointer (phones and tablets §5.3). */
const ITEM = "[@media(pointer:coarse)]:min-h-11";

export interface OutlineRowMenuContentProps {
  title: string;
  foldable: boolean;
  folded: boolean;
  canMove: { up: boolean; down: boolean };
  finalFocus: () => HTMLElement | boolean;
  onFold: () => void;
  onMove: (direction: "up" | "down") => void;
}

/**
 * An outline row's ⋯ menu (phones and tablets §5.4, M22): Fold, Move up,
 * Move down. In the menu chunk (`menu-bodies.ts`), so the outline keeps
 * only the trigger.
 */
export function OutlineRowMenuContent({
  title,
  foldable,
  folded,
  canMove,
  finalFocus,
  onFold,
  onMove,
}: OutlineRowMenuContentProps) {
  const reasonId = useId();
  const move = (direction: "up" | "down") => {
    const reason = canMove[direction] ? undefined : EDGE[direction];
    const Icon = direction === "up" ? ArrowUpIcon : ArrowDownIcon;
    return (
      <DropdownMenuItem
        className={ITEM}
        disabled={reason !== undefined}
        aria-describedby={reason ? `${reasonId}-${direction}` : undefined}
        data-outline-move={direction}
        onClick={() => onMove(direction)}
      >
        <Icon aria-hidden="true" />
        <span>{direction === "up" ? "Move up" : "Move down"}</span>
        {reason ? (
          <DropdownMenuReason
            id={`${reasonId}-${direction}`}
            className="ps-5.5"
          >
            {reason}
          </DropdownMenuReason>
        ) : null}
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenuContent
      align="end"
      finalFocus={finalFocus}
      aria-label={t("core.toc.rowMenu", "Section: {title}", { title })}
      data-outline-row-menu=""
      className="min-w-48"
    >
      {foldable ? (
        <DropdownMenuItem className={ITEM} onClick={onFold}>
          <ChevronsDownUpIcon aria-hidden="true" />
          <span>{folded ? "Unfold section" : "Fold section"}</span>
        </DropdownMenuItem>
      ) : null}
      {move("up")}
      {move("down")}
    </DropdownMenuContent>
  );
}
