"use client";

import { type ReactNode, useEffect, useMemo, useRef } from "react";

import { Button } from "@/components/ui/button";
import type { Id } from "@/lib/comments/model";
import { isOpen, type Thread } from "@/lib/comments/threads";
import { CloseIcon } from "@/lib/icons";

import { COMMENT_COPY } from "./copy";
import { type CardContext, ThreadCard } from "./thread-card";

export interface CommentsPanelProps {
  threads: readonly Thread[];
  /** Open, attached threads in document order. */
  order: readonly Id[];
  detached: ReadonlySet<Id>;
  active: Id | null;
  /** The thread to scroll to and focus; `n` changes on each request. */
  focus: { id: Id | null; n: number };
  /** The draft card, at the top when there is no rail. */
  draft: ReactNode;
  ctx: CardContext;
  /** Why this window can't write comments, for the footer. */
  blocked: string | null;
  emptyCopy: string;
  /** Below the toolbar, in viewport px. */
  top: number;
  onClose: () => void;
}

/**
 * The Comments panel (§11.2): the list view at any width, a 360 px sheet
 * over the right side (a bottom sheet on phones) that never pushes the
 * content. A `complementary` landmark named "Comments"; Esc closes it and
 * returns focus to the editor.
 */
export function CommentsPanel({
  threads,
  order,
  detached,
  active,
  focus,
  draft,
  ctx,
  blocked,
  emptyCopy,
  top,
  onClose,
}: CommentsPanelProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  // Open threads in document order, then Detached ones (no line).
  const shown = useMemo(() => {
    const byId = new Map(threads.map((thread) => [thread.tid, thread]));
    const attached = order.flatMap((tid) => byId.get(tid) ?? []);
    const lost = threads.filter(
      (thread) => isOpen(thread) && detached.has(thread.tid),
    );
    return [...attached, ...lost];
  }, [threads, order, detached]);

  // Focus the requested thread (or the first), once per request; the draft
  // takes focus itself. Keyed on the request only: a draft closing after a
  // post must leave focus in the editor.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    if (!focus.n || draftRef.current) return;
    const list = listRef.current;
    const card =
      (focus.id &&
        list?.querySelector<HTMLElement>(
          `[data-comment-card="${CSS.escape(focus.id)}"]`,
        )) ||
      list?.querySelector<HTMLElement>("[data-comment-card]") ||
      panelRef.current;
    card?.scrollIntoView({ block: "nearest" });
    card?.focus({ preventScroll: true });
  }, [focus]);

  return (
    <aside
      ref={panelRef}
      className="cm-panel"
      aria-label={COMMENT_COPY.panel}
      tabIndex={-1}
      style={{ "--cm-panel-top": `${top}px` } as React.CSSProperties}
      data-comments-panel
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <header className="cm-panel-head">
        <h2 className="cm-panel-title">{COMMENT_COPY.panel}</h2>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={COMMENT_COPY.closePanel}
          onClick={onClose}
        >
          <CloseIcon />
        </Button>
      </header>
      <div className="cm-panel-body">
        {draft}
        {shown.length === 0 && !draft ? (
          <p className="cm-empty">{emptyCopy}</p>
        ) : (
          <ul ref={listRef} className="cm-list">
            {shown.map((thread) => (
              <li key={thread.tid}>
                <ThreadCard
                  thread={thread}
                  detached={detached.has(thread.tid)}
                  active={active === thread.tid}
                  variant="panel"
                  ctx={ctx}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      <footer className="cm-panel-foot">
        {blocked && <p>{blocked}</p>}
        <p>{COMMENT_COPY.names}</p>
      </footer>
    </aside>
  );
}
