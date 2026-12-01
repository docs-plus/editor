"use client";

import { useState } from "react";

import {
  focusLostOnClose,
  menuBody,
  prefetchMenuBodies,
  useMenuGate,
} from "@/components/smart-toolbar/lazy-menu";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu-trigger";
import { t } from "@/lib/i18n/t-core";
import { MoreHorizontalIcon } from "@/lib/icons";

/** The popup and items are in the menu chunk (`outline-row-menu-body.tsx`). */
const OutlineRowMenuContent = /* @__PURE__ */ menuBody(
  (bodies) => bodies.OutlineRowMenuContent ?? NoMenu,
);

type Direction = "up" | "down";

/** Never rendered: the trigger exists only in a build with the flag. */
function NoMenu() {
  return null;
}

export interface OutlineRowMenuProps {
  id: string;
  title: string;
  foldable: boolean;
  folded: boolean;
  /** Which moves the section has, read when the menu opens. */
  canMove: (id: string) => Record<Direction, boolean>;
  onToggleFold: (id: string) => void;
  onMove: (id: string, direction: Direction, title: string) => void;
}

/**
 * An outline row's ⋯ (phones and tablets §5.2, §5.4, M22): Fold, Move up
 * and Move down, for touch, where the outline has no drag on phones, and
 * for the keyboard. The trigger is a 44 px target on a coarse pointer;
 * the menu loads with the toolbar menus' chunk.
 */
export function OutlineRowMenu({
  id,
  title,
  foldable,
  folded,
  canMove,
  onToggleFold,
  onMove,
}: OutlineRowMenuProps) {
  const [open, setOpen] = useState(false);
  const [moves, setMoves] = useState<Record<Direction, boolean>>({
    up: false,
    down: false,
  });
  const request = useMenuGate(setOpen);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next, details) => {
        if (next) setMoves(canMove(id));
        request(next, details);
      }}
    >
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="toc-sidebar-row-menu"
            aria-label={t("core.toc.rowMore", "More for “{title}”", { title })}
            onPointerEnter={prefetchMenuBodies}
            onFocus={prefetchMenuBodies}
          >
            <MoreHorizontalIcon aria-hidden="true" />
          </button>
        }
      />
      <OutlineRowMenuContent
        title={title}
        foldable={foldable}
        folded={folded}
        canMove={moves}
        finalFocus={focusLostOnClose}
        onFold={() => onToggleFold(id)}
        onMove={(direction) => onMove(id, direction, title)}
      />
    </DropdownMenu>
  );
}
