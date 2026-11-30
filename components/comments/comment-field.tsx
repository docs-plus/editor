"use client";

import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CLIENT_LIMITS } from "@/lib/comments/limits";
import type { CommentResult } from "@/lib/comments/store";

import { COMMENT_COPY, charactersLeft, refusalCopy } from "./copy";

/** "212 characters left" shows from this length on (§11.10). */
export const COUNT_FROM = 1_800;

export interface CommentFieldProps {
  label: string;
  placeholder: string;
  submitLabel: string;
  initial?: string;
  autoFocus?: boolean;
  /** Posts the text; a refusal stays under the field in §11.10's words. */
  onSubmit: (body: string) => CommentResult<object>;
  /** Cancel, or Esc; with text, Esc asks "Discard this comment?" first. */
  onCancel: () => void;
  /** Reports the text as it changes (a reply kept when its thread goes). */
  onChange?: (body: string) => void;
  /** Muted line in the card footer ("Will be sent when you're back online."). */
  footer?: ReactNode;
  /** Shown above the field ("Commenting as …"). */
  header?: ReactNode;
}

/**
 * The text field of the draft card, a reply and an edit (§11.1, §11.10):
 * ⌘Enter (Ctrl+Enter) posts, Esc cancels, the count shows from 1,800, and
 * Post is disabled while empty or too long. Plain text only.
 */
export function CommentField({
  label,
  placeholder,
  submitLabel,
  initial = "",
  autoFocus = false,
  onSubmit,
  onCancel,
  onChange,
  footer,
  header,
}: CommentFieldProps) {
  const [text, setText] = useState(initial);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const tooLong = text.length > CLIENT_LIMITS.body;
  const empty = text.trim().length === 0;

  // Before paint, in the same task as the command: no keystroke can reach
  // the selection in between.
  useLayoutEffect(() => {
    if (!autoFocus) return;
    const field = fieldRef.current;
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(field.value.length, field.value.length);
  }, [autoFocus]);

  const submit = () => {
    if (empty || tooLong) return;
    const result = onSubmit(text);
    if (result.ok) {
      setText("");
      setRefusal(null);
      onChange?.("");
    } else {
      setRefusal(refusalCopy(result.reason));
    }
  };

  const cancel = () => {
    if (text.trim() && text !== initial) setConfirming(true);
    else onCancel();
  };

  const hint = tooLong
    ? COMMENT_COPY.tooLong
    : (refusal ??
      (text.length >= COUNT_FROM
        ? charactersLeft(CLIENT_LIMITS.body - text.length)
        : null));

  return (
    <div className="cm-field" data-comment-field>
      {header}
      <textarea
        ref={fieldRef}
        className="cm-input"
        aria-label={label}
        aria-describedby={hint ? hintId : undefined}
        aria-invalid={tooLong || undefined}
        placeholder={placeholder}
        value={text}
        rows={2}
        dir="auto"
        onChange={(event) => {
          setText(event.target.value);
          setRefusal(null);
          onChange?.(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.stopPropagation();
            submit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
      />
      {hint && (
        <p
          id={hintId}
          className="cm-hint"
          data-tone={tooLong || refusal ? "warn" : undefined}
          aria-live="polite"
        >
          {hint}
        </p>
      )}
      <div className="cm-field-actions">
        <Button size="sm" variant="ghost" onClick={cancel}>
          {COMMENT_COPY.cancel}
        </Button>
        <Button size="sm" disabled={empty || tooLong} onClick={submit}>
          {submitLabel}
        </Button>
      </div>
      {footer}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        {/* Both buttons move focus themselves (the field, or the editor). */}
        <DialogContent showCloseButton={false} finalFocus={false}>
          <DialogHeader>
            <DialogTitle>{COMMENT_COPY.discardTitle}</DialogTitle>
            <DialogDescription className="sr-only">
              {COMMENT_COPY.discardTitle}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setConfirming(false);
                fieldRef.current?.focus();
              }}
            >
              {COMMENT_COPY.keepEditing}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirming(false);
                setText("");
                onChange?.("");
                onCancel();
              }}
            >
              {COMMENT_COPY.discard}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
