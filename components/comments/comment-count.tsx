"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import { MessageSquareIcon } from "@/lib/icons";

import { COMMENT_COPY, tabLabel } from "./copy";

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
}: {
  wrapper: HTMLElement;
  count: number;
  panelOpen: boolean;
  onOpen: () => void;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const toolbar = wrapper.querySelector<HTMLElement>(
      ':scope > [role="toolbar"]',
    );
    if (!toolbar) return;
    const group = document.createElement("div");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", COMMENT_COPY.panel);
    group.setAttribute("data-toolbar-group", "comments");
    group.className = "cm-count-group";
    toolbar.insertBefore(
      group,
      toolbar.querySelector(':scope > [data-toolbar-group="theme"]'),
    );
    setSlot(group);
    return () => {
      group.remove();
      setSlot(null);
    };
  }, [wrapper]);

  if (!slot || (count === 0 && !panelOpen)) return null;
  return createPortal(
    <Button
      size="sm"
      variant="ghost"
      className="cm-count"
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
