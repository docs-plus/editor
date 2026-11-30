"use client";

import { type CSSProperties, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CommentsController } from "@/extensions/comments/comments-controller";
import { type Id, isDeletedMessage } from "@/lib/comments/model";
import { suggestionOf } from "@/lib/comments/suggestion";
import type { Thread, ThreadMessage } from "@/lib/comments/threads";

import { CommentField } from "./comment-field";
import {
  appliedBy,
  COMMENT_COPY,
  deleteThreadQuestion,
  refusalCopy,
  resolvedBy,
  suggestionDescription,
  threadLabel,
} from "./copy";
import { formatCommentTime } from "./layout";

/** What every card needs from the layer. */
export interface CardContext {
  controller: CommentsController;
  /** This browser's author id in this document. */
  myId: Id;
  /** `canComment()` now. */
  canWrite: boolean;
  /** The sharer, or the owner of a Local or library document (§6.1). */
  manageAll: boolean;
  /** A live document: deletes reach everyone with the link. */
  shared: boolean;
  /** Offline in a live document: posts wait for the connection. */
  offline: boolean;
  /** The editor has a non-empty selection (Re-attach needs one). */
  hasSelection: boolean;
  activate(tid: Id): void;
  /** Enter on a card: the caret to the range's start, scrolled to the top. */
  goTo(tid: Id): void;
  /** The Undo pill (§9.1). */
  pill(text: string, undo?: () => void): void;
  /** Reports a reply's text, kept if the thread is deleted meanwhile. */
  replyChanged(tid: Id, body: string): void;
}

export interface ThreadCardProps {
  thread: Thread;
  detached: boolean;
  active: boolean;
  /** The panel shows the quote; a rail card sits beside it. */
  variant: "rail" | "panel";
  ctx: CardContext;
  style?: CSSProperties;
  ref?: (node: HTMLElement | null) => void;
}

const replyCount = (thread: Thread) => Math.max(0, thread.messages.length - 1);

/** The author's caret colour: always a palette entry (§4.3). */
const Dot = ({ color }: { color: string }) => (
  <span
    aria-hidden="true"
    className="cm-dot"
    style={{ backgroundColor: color }}
  />
);

function MessageView({
  tid,
  message,
  ctx,
  readOnly,
}: {
  tid: Id;
  message: ThreadMessage;
  ctx: CardContext;
  readOnly: boolean;
}) {
  const [editing, setEditing] = useState(false);
  if (isDeletedMessage(message)) {
    return (
      <li className="cm-msg" data-deleted>
        <p className="cm-muted">{COMMENT_COPY.deletedReply}</p>
      </li>
    );
  }
  const own = message.au.id === ctx.myId;
  const opening = message.mid === tid;
  const canEdit = own && ctx.canWrite && !readOnly;
  // The opening message deletes the thread, which has its own button.
  const canDelete =
    !opening && ctx.canWrite && !readOnly && (own || ctx.manageAll);
  return (
    <li className="cm-msg">
      <div className="cm-msg-head">
        <Dot color={message.au.k} />
        <span className="cm-name" dir="auto">
          {message.au.n}
        </span>
        <span className="cm-time">
          {formatCommentTime(message.c)}
          {message.ed ? ` ${COMMENT_COPY.edited}` : ""}
        </span>
        {(canEdit || canDelete) && !editing && (
          <span className="cm-msg-tools">
            {canEdit && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setEditing(true)}
              >
                {COMMENT_COPY.edit}
              </Button>
            )}
            {canDelete && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  ctx.controller.store.deleteMessage(tid, message.mid)
                }
              >
                {COMMENT_COPY.delete}
              </Button>
            )}
          </span>
        )}
      </div>
      {editing ? (
        <CommentField
          label={COMMENT_COPY.edit}
          placeholder={COMMENT_COPY.replyPlaceholder}
          submitLabel={COMMENT_COPY.save}
          initial={message.b}
          autoFocus
          onSubmit={(body) => {
            const result = ctx.controller.store.edit(tid, message.mid, body);
            if (result.ok) setEditing(false);
            return result;
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <p className="cm-body" dir="auto">
          {message.b}
        </p>
      )}
    </li>
  );
}

/**
 * A thread's suggested replacement (§9.2): the old text struck through and
 * the new one, then Apply (one undo step; the pill's Undo also reopens).
 * Apply is disabled once the text changed ("Edit it by hand"), and a range
 * with marks warns first that the formatting goes.
 */
function Suggestion({
  tid,
  quote,
  suggestion,
  canApply,
  ctx,
}: {
  tid: Id;
  quote: string;
  suggestion: string;
  canApply: boolean;
  ctx: CardContext;
}) {
  const view = canApply ? ctx.controller.suggestion(tid) : null;
  const stale = view !== null && !view.fresh;
  // Apply is a text edit: only where the editor takes edits.
  const showApply = canApply && view?.editable === true;
  const apply = () => {
    const result = ctx.controller.applySuggestion(tid);
    if (result.ok) ctx.pill(COMMENT_COPY.appliedPill, result.undo);
    else ctx.pill(refusalCopy(result.reason));
  };
  return (
    <div className="cm-suggestion" data-comment-suggestion>
      <p className="cm-suggest-label">{COMMENT_COPY.suggestionLabel}</p>
      <p className="cm-suggest-diff" dir="auto">
        <span className="sr-only">
          {suggestionDescription(quote, suggestion)}
        </span>
        <span aria-hidden="true">
          <del>{quote}</del> <ins>{suggestion}</ins>
        </span>
      </p>
      {view?.formatted && !stale && (
        <p className="cm-muted">{COMMENT_COPY.replacesFormatting}</p>
      )}
      {showApply && (
        <Button
          size="xs"
          variant="outline"
          data-comment-apply
          disabled={stale}
          title={stale ? COMMENT_COPY.stale : undefined}
          aria-description={stale ? COMMENT_COPY.stale : undefined}
          onClick={apply}
        >
          {COMMENT_COPY.apply}
        </Button>
      )}
    </div>
  );
}

/**
 * One thread (§11.4–§11.8), in the rail beside its line or in the panel.
 * Text renders as plain text in React text nodes; links aren't clickable
 * (§4.3). An inactive rail card shows the opening message and the reply
 * count; the active one shows everything and the reply field.
 */
export function ThreadCard({
  thread,
  detached,
  active,
  variant,
  ctx,
  style,
  ref,
}: ThreadCardProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { tid, head } = thread;
  const replies = replyCount(thread);
  const resolved = !!thread.status?.r;
  const readOnly = thread.newer;
  const ownThread = head.au.id === ctx.myId;
  const canDeleteThread =
    ctx.canWrite && !readOnly && (ownThread || ctx.manageAll);
  const expanded = active || variant === "panel";
  const messages = expanded ? thread.messages : thread.messages.slice(0, 1);
  const label = threadLabel(head.au.n, head.q, replies);
  // Only a suggestion that passes the entry check's rule is shown.
  const suggestion = suggestionOf(head);

  const resolve = (next: boolean) => {
    const result = ctx.controller.store.setResolved(tid, next);
    if (result.ok && next) {
      ctx.pill(COMMENT_COPY.resolvedPill, () =>
        ctx.controller.store.setResolved(tid, false),
      );
    }
  };

  const deleteThread = () => {
    setConfirmDelete(false);
    const result = ctx.controller.store.deleteThread(tid);
    if (result.ok) {
      ctx.pill(COMMENT_COPY.deletedPill, () =>
        ctx.controller.store.restore(result.removed),
      );
    }
  };

  const selectionEmpty = !ctx.hasSelection;

  return (
    <article
      ref={ref}
      className="cm-card"
      data-comment-card={tid}
      data-variant={variant}
      data-active={active || undefined}
      data-resolved={resolved || undefined}
      aria-label={label}
      tabIndex={-1}
      style={style}
      onFocus={(event) => {
        // Only the card itself: activating on a button's focus would grow
        // this card and shrink the last active one between mousedown and
        // click, moving the button out from under the pointer.
        if (!active && event.target === event.currentTarget) ctx.activate(tid);
      }}
      onMouseDown={(event) => {
        if (!active && !(event.target as HTMLElement).closest("button")) {
          ctx.activate(tid);
        }
      }}
    >
      {readOnly ? (
        <p className="cm-muted">{COMMENT_COPY.newerThread}</p>
      ) : (
        <>
          {detached && (
            <div className="cm-detached">
              <span className="cm-badge">{COMMENT_COPY.detached}</span>
              <p className="cm-muted">{COMMENT_COPY.detachedLine}</p>
            </div>
          )}
          {(variant === "panel" || detached) && (
            <blockquote className="cm-quote" dir="auto">
              {head.q}
            </blockquote>
          )}
          {resolved && thread.status && (
            <p className="cm-muted" data-comment-applied={thread.status.ap}>
              {thread.status.ap
                ? appliedBy(thread.status.by.n)
                : resolvedBy(
                    thread.status.by.n,
                    formatCommentTime(thread.status.at),
                  )}
            </p>
          )}
          {suggestion !== null && (
            <Suggestion
              tid={tid}
              quote={head.q}
              suggestion={suggestion}
              canApply={expanded && ctx.canWrite && !resolved && !detached}
              ctx={ctx}
            />
          )}
          <ul className="cm-messages">
            {messages.map((message) => (
              <MessageView
                key={message.mid}
                tid={tid}
                message={message}
                ctx={ctx}
                readOnly={readOnly}
              />
            ))}
          </ul>
          {!expanded && replies > 0 && (
            <p className="cm-muted">
              {replies === 1 ? "1 reply" : `${replies} replies`}
            </p>
          )}
          {expanded && (
            <div className="cm-actions">
              {detached && ctx.canWrite && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={selectionEmpty}
                  title={
                    selectionEmpty
                      ? COMMENT_COPY.reattachNoSelection
                      : undefined
                  }
                  aria-description={
                    selectionEmpty
                      ? COMMENT_COPY.reattachNoSelection
                      : undefined
                  }
                  onClick={() => ctx.controller.reattach(tid)}
                >
                  {COMMENT_COPY.reattach}
                </Button>
              )}
              {ctx.canWrite && (
                <Button
                  size="xs"
                  variant="outline"
                  data-comment-resolve
                  onClick={() => resolve(!resolved)}
                >
                  {resolved ? COMMENT_COPY.reopen : COMMENT_COPY.resolve}
                </Button>
              )}
              {canDeleteThread && (
                <Button
                  size="xs"
                  variant="ghost"
                  data-comment-delete
                  onClick={() => setConfirmDelete(true)}
                >
                  {COMMENT_COPY.delete}
                </Button>
              )}
            </div>
          )}
          {active && ctx.canWrite && !resolved && (
            <CommentField
              label={COMMENT_COPY.replyPlaceholder}
              placeholder={COMMENT_COPY.replyPlaceholder}
              submitLabel={COMMENT_COPY.postReply}
              onSubmit={(body) => ctx.controller.store.reply(tid, body)}
              onCancel={() => ctx.activate(tid)}
              onChange={(body) => ctx.replyChanged(tid, body)}
              footer={
                ctx.offline ? (
                  <p className="cm-muted">{COMMENT_COPY.offline}</p>
                ) : null
              }
            />
          )}
        </>
      )}
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              {deleteThreadQuestion(replies, ctx.shared)}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {deleteThreadQuestion(replies, ctx.shared)}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              {COMMENT_COPY.cancel}
            </Button>
            <Button variant="destructive" onClick={deleteThread}>
              {COMMENT_COPY.delete}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
