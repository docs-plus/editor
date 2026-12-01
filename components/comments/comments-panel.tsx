"use client";

import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
} from "react";

import { Button } from "@/components/ui/button";
import type { Id } from "@/lib/comments/model";
import { isOpen, type Thread } from "@/lib/comments/threads";
import { CloseIcon } from "@/lib/icons";

import { COMMENT_COPY, tabLabel } from "./copy";
import { type CardContext, ThreadCard } from "./thread-card";

export type PanelTab = "open" | "resolved";
export type PanelSort = "document" | "newest";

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
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  sort: PanelSort;
  onSort: (sort: PanelSort) => void;
  /** Hide Comments (§11.2): the rail, markers and highlights, this window. */
  hidden: boolean;
  onToggleHidden: () => void;
  onClose: () => void;
}

/** The newest message's time: what "Newest" sorts by. */
const lastActivity = (thread: Thread) =>
  thread.messages.reduce((latest, message) => Math.max(latest, message.c), 0) ||
  thread.head.c;

/**
 * The threads a tab lists (§11.6): Open is attached threads in document
 * order then Detached ones (no line); Resolved is in creation order.
 * "Newest" sorts either by latest activity.
 */
export function panelThreads(
  threads: readonly Thread[],
  order: readonly Id[],
  detached: ReadonlySet<Id>,
  tab: PanelTab,
  sort: PanelSort,
): Thread[] {
  let list: Thread[];
  if (tab === "resolved") {
    list = threads.filter((thread) => !isOpen(thread));
  } else {
    const byId = new Map(threads.map((thread) => [thread.tid, thread]));
    const attached = order.flatMap((tid) => byId.get(tid) ?? []);
    const lost = threads.filter(
      (thread) => isOpen(thread) && detached.has(thread.tid),
    );
    list = [...attached, ...lost];
  }
  if (sort === "newest") {
    list = [...list].sort((a, b) => lastActivity(b) - lastActivity(a));
  }
  return list;
}

/**
 * The Comments panel (§11.2, §11.6): the list view at any width, a 360 px
 * sheet over the right side (a bottom sheet on phones) that never pushes
 * the content. A `complementary` landmark named "Comments" with Open and
 * Resolved tabs and a sort; Esc closes it and returns focus to the editor.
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
  tab,
  onTab,
  sort,
  onSort,
  hidden,
  onToggleHidden,
  onClose,
}: CommentsPanelProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const sortId = useId();
  const listId = useId();

  const openCount = useMemo(
    () => panelThreads(threads, order, detached, "open", "document").length,
    [threads, order, detached],
  );
  const resolvedCount = useMemo(
    () => threads.filter((thread) => !isOpen(thread)).length,
    [threads],
  );
  const shown = useMemo(
    () => panelThreads(threads, order, detached, tab, sort),
    [threads, order, detached, tab, sort],
  );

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

  const tabButton = (value: PanelTab, name: string, count: number) => (
    <button
      type="button"
      role="tab"
      id={`${listId}-${value}`}
      className="cm-tab"
      aria-selected={tab === value}
      aria-controls={listId}
      tabIndex={tab === value ? 0 : -1}
      data-comments-tab={value}
      onClick={() => onTab(value)}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
          event.preventDefault();
          const next = value === "open" ? "resolved" : "open";
          onTab(next);
          panelRef.current
            ?.querySelector<HTMLElement>(`[data-comments-tab="${next}"]`)
            ?.focus();
        }
      }}
    >
      {tabLabel(name, count)}
    </button>
  );

  return (
    <aside
      ref={panelRef}
      className="cm-panel"
      aria-label={COMMENT_COPY.panel}
      tabIndex={-1}
      style={{ "--cm-panel-top": `${top}px` } as CSSProperties}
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
        <div className="cm-panel-tools">
          <Button
            size="xs"
            variant="ghost"
            aria-pressed={hidden}
            data-comments-hide
            onClick={onToggleHidden}
          >
            {hidden ? COMMENT_COPY.show : COMMENT_COPY.hide}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={COMMENT_COPY.closePanel}
            onClick={onClose}
          >
            <CloseIcon />
          </Button>
        </div>
      </header>
      <div className="cm-panel-controls">
        <div role="tablist" aria-label={COMMENT_COPY.panel} className="cm-tabs">
          {tabButton("open", COMMENT_COPY.openTab, openCount)}
          {tabButton("resolved", COMMENT_COPY.resolvedTab, resolvedCount)}
        </div>
        <label className="cm-sort" htmlFor={sortId}>
          <span className="sr-only">{COMMENT_COPY.sortLabel}</span>
          <select
            id={sortId}
            value={sort}
            onChange={(event) => onSort(event.target.value as PanelSort)}
          >
            <option value="document">{COMMENT_COPY.sortDocument}</option>
            <option value="newest">{COMMENT_COPY.sortNewest}</option>
          </select>
        </label>
      </div>
      <div
        className="cm-panel-body"
        id={listId}
        role="tabpanel"
        aria-labelledby={`${listId}-${tab}`}
      >
        {tab === "open" && draft}
        {shown.length === 0 && !(tab === "open" && draft) ? (
          <p className="cm-empty">
            {tab === "resolved"
              ? COMMENT_COPY.emptyResolved
              : threads.length
                ? COMMENT_COPY.noOpen
                : emptyCopy}
          </p>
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
