"use client";

/**
 * Version History… (P4.8; details spec §7): a document's saved versions,
 * newest first, with a read-only preview and Restore This Version. Not the
 * daily snapshots ("version" is reserved for these, UX §9.3), and not
 * Restore from backup.
 *
 * - **Save Version…** names the document as it is now (`labelled`).
 * - **Restore This Version** closes the dialog; the shell saves the current
 *   text as an automatic version, then applies the chosen one as one
 *   forward edit with Undo (`restore-version.ts`).
 * - TinyDocy keeps the 20 newest named and 14 newest automatic versions
 *   (P4.0's pruning, in the worker).
 *
 * A lazy desktop chunk: the shell imports it on first use.
 */
import type { JSONContent } from "@tiptap/core";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import * as Y from "yjs";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { MAX_VERSION_LABEL } from "@/desktop/shared/limits";
import { yDocToJSON } from "@/lib/headless/headless-schema";
import type { DocVersion, DocVersions } from "@/lib/platform/doc-versions";

import { renderPreview } from "./file-actions";
import { dayLabel } from "./file-words";

export const VERSION_COPY = {
  title: (name: string) => `Version history of “${name || "Untitled"}”`,
  list: "Versions",
  reading: "Reading the versions…",
  failed: "Couldn't read the versions.",
  empty: "No versions yet. Save one to come back to this point later.",
  auto: "Automatic version",
  preWipe: "Before someone else emptied it",
  note: "TinyDocy keeps your 20 newest named versions and its 14 newest automatic ones.",
  save: "Save Version…",
  nameLabel: "Version name",
  saveConfirm: "Save",
  saveFailed: "Couldn't save the version.",
  restore: "Restore This Version",
  keepFailed:
    "Couldn't keep the current version, so nothing was restored. Try again.",
} as const;

/** `text` in Unicode first-strong isolates (FSI … PDI). */
const isolate = (text: string) => `\u2068${text}\u2069`;

/** The pill after a restore. */
export function restoredVersionMessage(
  title: string,
  version: DocVersion,
): string {
  // First-strong isolates: a right-to-left name can't reorder the sentence.
  const name = isolate(title || "Untitled");
  return version.kind === "labelled" && version.label
    ? `Restored “${name}” to “${isolate(version.label)}”.`
    : `Restored “${name}” to the version from ${versionWhen(version.createdAt)}.`;
}

/** A version's name in the list. */
export function versionName(version: DocVersion): string {
  if (version.kind === "labelled" && version.label) return version.label;
  return version.kind === "pre_wipe" ? VERSION_COPY.preWipe : VERSION_COPY.auto;
}

/** "Today, 14:05" or "Wed 12 Nov, 09:30". */
export function versionWhen(createdAt: number, today = new Date()): string {
  const at = new Date(createdAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const time = at.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${dayLabel(day, today)}, ${time}`;
}

/** A version's state as the editor's JSON. */
export function versionJSON(state: Uint8Array): JSONContent {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return yDocToJSON(doc);
  } finally {
    doc.destroy();
  }
}

function Preview({ json }: { json: JSONContent | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    if (json) renderPreview(json, container);
    else container.replaceChildren();
  }, [json]);
  return (
    <div
      ref={ref}
      className="dk-snap-preview tiptap"
      data-testid="version-preview"
      aria-label="Read-only preview"
      role="document"
    />
  );
}

export function VersionHistoryDialog({
  versions,
  docId,
  title,
  onClose,
  onRestore,
  beforeSave,
}: {
  versions: DocVersions;
  docId: string;
  title: string;
  onClose: () => void;
  /** Restore This Version: the dialog closes first. */
  onRestore: (version: DocVersion, json: JSONContent) => void;
  /** Saves the open document's edits before a version is taken. */
  beforeSave?: () => Promise<void>;
}) {
  const [list, setList] = useState<DocVersion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(0);
  const [preview, setPreview] = useState<{
    id: number;
    json: JSONContent | null;
  } | null>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const nameId = useId();

  const load = useCallback(
    (selectId?: number) =>
      versions.list(docId).then(
        (loaded) => {
          setList(loaded);
          const at = loaded.findIndex((v) => v.id === selectId);
          setSelected(Math.max(at, 0));
        },
        () => setFailed(true),
      ),
    [versions, docId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const current = list?.[selected] ?? null;
  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    versions.read(docId, current.id).then(
      (state) => {
        if (cancelled) return;
        let json: JSONContent | null = null;
        try {
          json = versionJSON(state);
        } catch {
          json = null;
        }
        setPreview({ id: current.id, json });
      },
      () => {
        if (!cancelled) setPreview({ id: current.id, json: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [versions, docId, current]);

  const move = (from: number, step: number) => {
    if (!list) return;
    const next = from + step;
    if (next < 0 || next >= list.length) return;
    setSelected(next);
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${next}"]`)
      ?.focus();
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const label = name.trim();
    if (!label || busy) return;
    setBusy(true);
    setError(null);
    try {
      await beforeSave?.();
      const id = await versions.save(docId, label);
      setNaming(false);
      setName("");
      await load(id ?? undefined);
    } catch {
      setError(VERSION_COPY.saveFailed);
    } finally {
      setBusy(false);
    }
  };

  const shown =
    preview && current && preview.id === current.id ? preview : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="lib-dialog dk-snap-dialog"
        showCloseButton={false}
        data-testid="versions-dialog"
      >
        <DialogTitle>
          <bdi dir="auto">{VERSION_COPY.title(title)}</bdi>
        </DialogTitle>
        {failed ? (
          <p className="lib-muted">{VERSION_COPY.failed}</p>
        ) : list === null ? (
          <p className="lib-muted" role="status">
            {VERSION_COPY.reading}
          </p>
        ) : list.length === 0 ? (
          <p className="lib-muted" role="status">
            {VERSION_COPY.empty}
          </p>
        ) : (
          <div className="dk-snap-body">
            <div
              ref={listRef}
              className="dk-snap-days"
              role="listbox"
              aria-label={VERSION_COPY.list}
            >
              {list.map((version, i) => (
                <div
                  key={version.id}
                  role="option"
                  data-index={i}
                  tabIndex={i === selected ? 0 : -1}
                  aria-selected={i === selected}
                  className="dk-snap-day dk-version"
                  onClick={() => setSelected(i)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      move(i, 1);
                    } else if (event.key === "ArrowUp") {
                      event.preventDefault();
                      move(i, -1);
                    }
                  }}
                >
                  <span className="dk-version-name">
                    <bdi dir="auto">{versionName(version)}</bdi>
                  </span>
                  <span className="dk-version-when lib-muted">
                    {versionWhen(version.createdAt)}
                  </span>
                </div>
              ))}
            </div>
            <Preview json={shown?.json ?? null} />
          </div>
        )}
        {naming ? (
          <form className="dk-version-form" onSubmit={save}>
            <label htmlFor={nameId}>{VERSION_COPY.nameLabel}</label>
            <Input
              id={nameId}
              autoFocus
              maxLength={MAX_VERSION_LABEL}
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setNaming(false);
                }
              }}
            />
            <Button type="submit" size="sm" disabled={!name.trim() || busy}>
              {VERSION_COPY.saveConfirm}
            </Button>
          </form>
        ) : null}
        {error ? (
          <p className="lib-muted" role="alert">
            {error}
          </p>
        ) : null}
        <p className="lib-muted dk-snap-note">{VERSION_COPY.note}</p>
        <DialogFooter className="lib-dialog-footer dk-version-footer">
          <Button
            variant="outline"
            className="dk-version-save"
            disabled={naming}
            onClick={() => setNaming(true)}
          >
            {VERSION_COPY.save}
          </Button>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!current || !shown?.json}
            onClick={() => {
              if (!current || !shown?.json) return;
              onClose();
              onRestore(current, shown.json);
            }}
          >
            {VERSION_COPY.restore}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
