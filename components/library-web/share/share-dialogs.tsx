"use client";

/**
 * Sharing's dialogs in My documents (W10; web library §8.1, §8.3):
 *
 * - **Consent** before anything leaves the browser (plan §5.4's list,
 *   plus the only-key line and, in a Safari tab, the 7-day line).
 * - **Save a stop-sharing key…** (Q2 = a): Copy key or Download key file.
 *   The key shows only here, and only because the person asked for it.
 * - **Stop a link with a key…**: paste a saved key, or open its file.
 */
import { useEffect, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { announce } from "@/lib/announce";
import type { WebConsentDetails } from "@/lib/platform/web/library/web-share-host";
import { STOP_KEY_FILE_NAME, stopKeyFile } from "@/lib/sharing/stop-key";

import {
  consentCopy,
  joinQuestion,
  STOP_KEY_WARNING,
  STOP_WITH_KEY_COPY,
  type StopWithKeyOutcome,
} from "./share-copy";

/** How long the key file's blob URL lives after Download key file. */
const KEY_URL_LIFETIME_MS = 30_000;
export function ShareConsentDialog({
  details,
  safariTab,
  termsHref,
  onAnswer,
}: {
  details: WebConsentDetails | null;
  safariTab: boolean;
  termsHref: string | null;
  onAnswer: (accept: boolean) => void;
}) {
  const copy = details ? consentCopy(details, safariTab) : null;
  return (
    <Dialog
      open={details !== null}
      onOpenChange={(open) => {
        if (!open) onAnswer(false);
      }}
    >
      <DialogContent showCloseButton={false} className="lws-dialog">
        {copy ? (
          <>
            <DialogHeader>
              <DialogTitle dir="auto">{copy.title}</DialogTitle>
              <DialogDescription render={<div />}>
                <ul className="lws-points">
                  {copy.points.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
              </DialogDescription>
            </DialogHeader>
            <div className="lws-cautions">
              {copy.cautions.map((line) => (
                <p key={line} className="lws-caution">
                  {line}
                </p>
              ))}
            </div>
            <p className={copy.blocked ? "lws-error" : "lws-muted"}>
              {copy.size}
            </p>
            {termsHref ? (
              <p className="lws-muted">
                The{" "}
                <a href={termsHref} target="_blank" rel="noopener noreferrer">
                  terms of use
                </a>{" "}
                apply.
              </p>
            ) : null}
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => onAnswer(false)}
                autoFocus
              >
                Cancel
              </Button>
              <Button
                disabled={copy.blocked}
                onClick={() => onAnswer(true)}
                data-testid="share-consent-accept"
              >
                Share
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function SaveStopKeyDialog({
  open,
  title,
  readKey,
  onSaved,
  onClose,
}: {
  open: boolean;
  title: string;
  /** Reads the key when the dialog opens: never kept in React state longer. */
  readKey: () => Promise<string | null>;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [key, setKey] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const fieldId = useId();

  useEffect(() => {
    if (!open) {
      setKey(null);
      setFailed(false);
      return;
    }
    let live = true;
    readKey().then(
      (value) => {
        if (!live) return;
        setKey(value);
        setFailed(value === null);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [open, readKey]);

  const copyKey = async () => {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      announce("Key copied.");
      onSaved();
    } catch {
      announce("Couldn’t copy. Download the key file instead.");
    }
  };

  const download = () => {
    if (!key) return;
    const blob = new Blob([stopKeyFile(key, title)], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = STOP_KEY_FILE_NAME;
    link.rel = "noopener";
    link.click();
    // Safari starts the download after click() returns: revoking at once
    // can cancel it, and Safari's users need this key most (§8.3).
    setTimeout(() => URL.revokeObjectURL(url), KEY_URL_LIFETIME_MS);
    onSaved();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="lws-dialog">
        <DialogHeader>
          <DialogTitle>Save a stop-sharing key</DialogTitle>
          <DialogDescription>{STOP_KEY_WARNING}</DialogDescription>
        </DialogHeader>
        <label htmlFor={fieldId} className="lws-label">
          Stop-sharing key
        </label>
        <input
          id={fieldId}
          className="lws-key"
          readOnly
          value={key ?? ""}
          spellCheck={false}
          autoComplete="off"
          onFocus={(event) => event.currentTarget.select()}
          data-testid="stop-key-value"
        />
        {failed ? (
          <p className="lws-error" role="alert">
            Couldn’t read this share’s key. Close this and try again.
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={!key} onClick={download}>
            Download key file
          </Button>
          <Button disabled={!key} onClick={() => void copyKey()}>
            Copy key
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Key files are a few hundred bytes; anything larger isn't one. */
const MAX_KEY_FILE_BYTES = 4096;

export function StopWithKeyDialog({
  open,
  onStop,
  onClose,
}: {
  open: boolean;
  onStop: (text: string) => Promise<StopWithKeyOutcome>;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<StopWithKeyOutcome | null>(null);
  const fieldId = useId();
  const messageId = useId();

  useEffect(() => {
    if (open) return;
    setText("");
    setBusy(false);
    setOutcome(null);
  }, [open]);

  const done = outcome === "stopped" || outcome === "already_ended";

  const stop = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    try {
      const result = await onStop(text);
      setOutcome(result);
      if (result === "stopped" || result === "already_ended") setText("");
    } finally {
      setBusy(false);
    }
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_KEY_FILE_BYTES) {
      setOutcome("not_a_key");
      return;
    }
    // The key is the file's line that starts with the prefix.
    const line = (await file.text())
      .split(/\r?\n/)
      .find((row) => row.trim().startsWith("tinydocy-stop."));
    setText(line?.trim() ?? "");
    setOutcome(line ? null : "not_a_key");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent className="lws-dialog">
        <DialogHeader>
          <DialogTitle>Stop a link with a key</DialogTitle>
          <DialogDescription>
            Paste a stop-sharing key you saved when you shared a document. The
            link stops working for everyone.
          </DialogDescription>
        </DialogHeader>
        <label htmlFor={fieldId} className="lws-label">
          Stop-sharing key
        </label>
        <input
          id={fieldId}
          className="lws-key"
          value={text}
          spellCheck={false}
          autoComplete="off"
          placeholder="tinydocy-stop.1.…"
          aria-invalid={
            outcome && !done && outcome !== "offline" ? true : undefined
          }
          aria-describedby={outcome ? messageId : undefined}
          onChange={(event) => {
            setText(event.target.value);
            setOutcome(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") void stop();
          }}
          data-testid="stop-with-key-input"
        />
        <label className="lws-file">
          <input
            type="file"
            accept=".txt,text/plain"
            className="sr-only"
            onChange={(event) => {
              void readFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <span>Open key file…</span>
        </label>
        {outcome ? (
          <p
            id={messageId}
            className={done ? "lws-muted" : "lws-error"}
            role={done ? "status" : "alert"}
          >
            {STOP_WITH_KEY_COPY[outcome]}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {done ? "Done" : "Cancel"}
          </Button>
          {done ? null : (
            <Button
              variant="destructive"
              disabled={busy || !text.trim()}
              onClick={() => void stop()}
            >
              {busy ? "Stopping…" : "Stop sharing"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function JoinDialog({
  role,
  busy,
  error,
  onAdd,
  onCancel,
}: {
  /** The link's role, or null when no join is asked. */
  role: "edit" | "view" | null;
  busy: boolean;
  error: string | null;
  onAdd: () => void;
  onCancel: () => void;
}) {
  const copy = role ? joinQuestion(role) : null;
  return (
    <Dialog
      open={role !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <DialogContent showCloseButton={false} className="lws-dialog">
        {copy ? (
          <>
            <DialogHeader>
              <DialogTitle>{copy.title}</DialogTitle>
              <DialogDescription>{copy.description}</DialogDescription>
            </DialogHeader>
            {error ? (
              <p className="lws-error" role="alert">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                variant="outline"
                onClick={onCancel}
                disabled={busy}
                autoFocus
              >
                Cancel
              </Button>
              <Button
                onClick={onAdd}
                disabled={busy}
                data-testid="library-join-add"
              >
                {busy ? "Adding…" : error ? "Try again" : "Add"}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
