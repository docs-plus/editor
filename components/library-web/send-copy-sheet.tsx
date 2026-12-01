"use client";

/**
 * Send a copy on a phone (phones and tablets §3.5, §7, PT-D7, M24), from
 * the document header's Share (⇪) and its ⋯. Each row says what the copy
 * is and does the one thing the platform allows:
 *
 * - **HTML:** tap → "Preparing Q4 plan.html…" → [Share…] [Download], or
 *   Download alone where `canShare` says no. Share… is a second tap, so
 *   `share()` runs inside a fresh activation.
 * - **Markdown:** [Share as text] (Notes, Mail, chat apps) and
 *   [Download .md]; prepared when the sheet opens, so both taps act at
 *   once. [Copy as Markdown] uses the clipboard from the tap.
 * - **TinyDocy document:** [Download] only (`.tinydoc` isn't shareable).
 * - **PDF:** [Print…], the OS print sheet (iOS offers Save to Files and
 *   Share there).
 *
 * The copy is made headless from what is stored (`send-copy.ts`, a lazy
 * chunk), never from the open editor.
 */
import { useEffect, useState } from "react";

import { useLibrary } from "@/components/library/library-context";
import { LibrarySurface } from "@/components/library/library-surface";
import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import {
  canShareFile,
  canShareText,
  SEND_COPY,
  shareFile,
  shareText,
} from "@/lib/platform/web/library/phone-share";
import type {
  CopyKind,
  PreparedCopy,
} from "@/lib/platform/web/library/send-copy";

const load = () => import("@/lib/platform/web/library/send-copy");

type RowState =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "ready"; copy: PreparedCopy }
  | { kind: "failed" };

/** The document's file name for `kind`, before it is made (for the copy). */
const nameFor = (title: string, kind: CopyKind) =>
  `${title.trim() || "Untitled"}.${kind}`;

export function SendCopySheet({
  phone,
  library,
  docId,
  title,
  onClose,
}: {
  phone: boolean;
  library: LibraryDb;
  docId: string;
  title: string;
  onClose: () => void;
}) {
  // The document's tag names, for Markdown's front matter.
  const { snapshot } = useLibrary();
  const tagIds = snapshot.items.find((doc) => doc.id === docId)?.tagIds;
  const tagKey = (tagIds ?? [])
    .flatMap((id) => {
      const tag = snapshot.tags.find((entry) => entry.id === id);
      return tag ? [tag.name] : [];
    })
    .join("\n");
  const [html, setHtml] = useState<RowState>({ kind: "idle" });
  const [md, setMd] = useState<RowState>({ kind: "preparing" });
  const [tinydoc, setTinydoc] = useState<RowState>({ kind: "preparing" });
  const [htmlProblem, setHtmlProblem] = useState<string | null>(null);
  const [mdProblem, setMdProblem] = useState<string | null>(null);
  const [tinydocDone, setTinydocDone] = useState(false);

  // Markdown and the TinyDocy file are made at once: their buttons then
  // act inside the tap (a share, a download), with nothing to wait for.
  useEffect(() => {
    let live = true;
    const tags = tagKey ? tagKey.split("\n") : [];
    const make = (kind: CopyKind, set: (state: RowState) => void) =>
      load()
        .then(({ prepareCopy }) => prepareCopy(library, docId, kind, tags))
        .then(
          (copy) =>
            live && set(copy ? { kind: "ready", copy } : { kind: "failed" }),
          () => live && set({ kind: "failed" }),
        );
    void make("md", setMd);
    void make("tinydoc", setTinydoc);
    return () => {
      live = false;
    };
  }, [library, docId, tagKey]);

  const prepareHtml = () => {
    setHtml({ kind: "preparing" });
    setHtmlProblem(null);
    load()
      .then(({ prepareCopy }) => prepareCopy(library, docId, "html", []))
      .then(
        (copy) => {
          setHtml(copy ? { kind: "ready", copy } : { kind: "failed" });
          if (copy) announce(SEND_COPY.ready(copy.file.name));
        },
        () => setHtml({ kind: "failed" }),
      );
  };

  const download = (copy: PreparedCopy) =>
    void load().then(({ downloadFile }) => downloadFile(copy.file));

  const htmlReady = html.kind === "ready" ? html.copy : null;
  const htmlShareable =
    htmlReady !== null && canShareFile(navigator, "html", htmlReady.file);
  const mdReady = md.kind === "ready" ? md.copy : null;
  const tinydocReady = tinydoc.kind === "ready" ? tinydoc.copy : null;

  return (
    <LibrarySurface
      phone={phone}
      keyboard={false}
      title={SEND_COPY.title}
      className="lwp-send"
      onClose={onClose}
    >
      <div className="lwp-sheet-body">
        <p className="lw-muted lwp-send-note">{SEND_COPY.note}</p>

        <section className="lwp-send-row" data-copy="html" aria-label="HTML">
          <h3>Web page (HTML)</h3>
          {html.kind === "idle" ? (
            <Button variant="outline" onClick={prepareHtml}>
              Make a web page
            </Button>
          ) : null}
          {html.kind === "preparing" ? (
            <p role="status">{SEND_COPY.preparing(nameFor(title, "html"))}</p>
          ) : null}
          {htmlReady ? (
            <>
              <p role="status">
                {htmlShareable
                  ? SEND_COPY.ready(htmlReady.file.name)
                  : SEND_COPY.cantShare}
              </p>
              {htmlProblem ? <p role="alert">{htmlProblem}</p> : null}
              <div className="lw-actions">
                {htmlShareable ? (
                  <Button
                    onClick={() =>
                      void shareFile(
                        navigator,
                        htmlReady.file,
                        htmlReady.title,
                      ).then((outcome) => {
                        if (outcome === "failed")
                          setHtmlProblem(SEND_COPY.shareFailed);
                      })
                    }
                  >
                    Share…
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => download(htmlReady)}>
                  Download
                </Button>
              </div>
            </>
          ) : null}
          {html.kind === "failed" ? (
            <p role="alert">{SEND_COPY.couldntPrepare}</p>
          ) : null}
        </section>

        <section className="lwp-send-row" data-copy="md" aria-label="Markdown">
          <h3>Markdown</h3>
          {mdProblem ? <p role="alert">{mdProblem}</p> : null}
          {mdReady ? (
            <div className="lw-actions">
              {canShareText(navigator) && mdReady.text !== undefined ? (
                <Button
                  onClick={() =>
                    void shareText(
                      navigator,
                      mdReady.title,
                      mdReady.text ?? "",
                    ).then((outcome) => {
                      if (outcome === "failed")
                        setMdProblem(SEND_COPY.shareFailed);
                    })
                  }
                >
                  Share as text
                </Button>
              ) : null}
              <Button variant="outline" onClick={() => download(mdReady)}>
                Download .md
              </Button>
              <Button
                variant="outline"
                onClick={() =>
                  void navigator.clipboard?.writeText(mdReady.text ?? "").then(
                    () => announce(SEND_COPY.copied),
                    () => setMdProblem("Couldn't copy. Try Download .md."),
                  )
                }
              >
                Copy as Markdown
              </Button>
            </div>
          ) : md.kind === "failed" ? (
            <p role="alert">{SEND_COPY.couldntPrepare}</p>
          ) : (
            <p role="status">{SEND_COPY.preparing(nameFor(title, "md"))}</p>
          )}
        </section>

        <section
          className="lwp-send-row"
          data-copy="tinydoc"
          aria-label="TinyDocy document"
        >
          <h3>TinyDocy document</h3>
          {tinydocReady ? (
            <>
              <div className="lw-actions">
                <Button
                  variant="outline"
                  onClick={() => {
                    download(tinydocReady);
                    setTinydocDone(true);
                  }}
                >
                  Download
                </Button>
              </div>
              {tinydocDone ? (
                <p role="status">{SEND_COPY.tinydocDone}</p>
              ) : null}
            </>
          ) : tinydoc.kind === "failed" ? (
            <p role="alert">{SEND_COPY.couldntPrepare}</p>
          ) : (
            <p role="status">
              {SEND_COPY.preparing(nameFor(title, "tinydoc"))}
            </p>
          )}
        </section>

        <section className="lwp-send-row" data-copy="pdf" aria-label="PDF">
          <h3>PDF</h3>
          <div className="lw-actions">
            <Button
              variant="outline"
              onClick={() => {
                onClose();
                // After the sheet has gone, so it isn't printed.
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => window.print()),
                );
              }}
            >
              Print…
            </Button>
          </div>
        </section>
      </div>
    </LibrarySurface>
  );
}
