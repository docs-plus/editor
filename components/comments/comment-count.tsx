"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import { MessageSquareIcon, MessageSquarePlusIcon } from "@/lib/icons";

import { COMMENT_COPY, tabLabel } from "./copy";

const COARSE = "(pointer: coarse)";

function subscribeCoarse(onChange: () => void): () => void {
  const query = window.matchMedia?.(COARSE);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

/** A touch tablet: the row exists only from 768 px, so no width check. */
function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribeCoarse,
    () => window.matchMedia?.(COARSE).matches ?? false,
    () => false,
  );
}

/**
 * The toolbar's comment count (§11.7): `MessageSquare` and the number of
 * open threads; it opens the panel. Hidden with no open threads unless the
 * panel is open. The lazy layer renders it into a group it adds before the
 * row's Theme group, so the editor chunk carries none of it; the row's
 * roving focus collects it like any other button. Phones have no row.
 */
export function CommentCount({
  wrapper,
  count,
  panelOpen,
  onOpen,
  onComment,
}: {
  wrapper: HTMLElement;
  count: number;
  panelOpen: boolean;
  onOpen: () => void;
  /**
   * Comment on the selection, when there is one and the person may: on a
   * touch tablet the button becomes "💬 Comment" (phones design §5.5),
   * which has no bubble and no selection cells.
   */
  onComment?: (() => void) | null;
}) {
  const touch = useCoarsePointer();
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  // The row is re-created when the window crosses the phone breakpoint
  // and back: watch the pane and put the group back in the new row.
  useEffect(() => {
    let group: HTMLElement | null = null;
    const place = () => {
      // The row only: the phone bar (`data-mobile-bar`) has its own 💬
      // cell and no count (phones design §5.5).
      const toolbar = wrapper.querySelector<HTMLElement>(
        ':scope > [role="toolbar"]:not([data-mobile-bar])',
      );
      if (group?.isConnected && group.parentElement === toolbar) return;
      group?.remove();
      group = null;
      if (toolbar) {
        group = document.createElement("div");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", COMMENT_COPY.panel);
        group.setAttribute("data-toolbar-group", "comments");
        group.className = "cm-count-group";
        toolbar.insertBefore(
          group,
          toolbar.querySelector(':scope > [data-toolbar-group="theme"]'),
        );
      }
      setSlot(group);
    };
    place();
    const watch = new MutationObserver(place);
    watch.observe(wrapper, { childList: true });
    return () => {
      watch.disconnect();
      group?.remove();
      setSlot(null);
    };
  }, [wrapper]);

  const comment = touch && onComment ? onComment : null;
  if (!slot || (count === 0 && !panelOpen && !comment)) return null;
  if (comment) {
    return createPortal(
      <Button
        size="sm"
        variant="ghost"
        className="cm-count pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        data-comments-count="comment"
        onMouseDown={(event) => event.preventDefault()}
        onClick={comment}
      >
        <MessageSquarePlusIcon aria-hidden="true" />
        <span>{COMMENT_COPY.button}</span>
      </Button>,
      slot,
    );
  }
  return createPortal(
    <Button
      size="sm"
      variant="ghost"
      className="cm-count pointer-coarse:min-h-11 pointer-coarse:min-w-11"
      aria-label={tabLabel(COMMENT_COPY.panel, count)}
      aria-pressed={panelOpen}
      title={COMMENT_COPY.panel}
      data-comments-count
      onClick={onOpen}
    >
      <MessageSquareIcon aria-hidden="true" />
      <span>{count}</span>
    </Button>,
    slot,
  );
}
