"use client";

/**
 * Send a copy on a phone (phones and tablets §3.5, §7, PT-D7, M24), from
 * the document header's Share (⇪) and its ⋯. Each row says what the copy
 * is and does the one thing the platform allows:
 *
 * - **HTML:** tap → "Preparing Q4 plan.html…" → [Share…] [Download], or
 *   Download alone where `canShare` says no. Share… is a second tap, so
 *   `share()` runs inside a fresh activation.
 * - **Markdown:** [Share as text] (Notes, Mail, chat apps), [Download]
 *   (a `.md`, or a `.zip` with an images folder) and [Copy as Markdown].
 * - **TinyDocy document:** [Download] only (`.tinydoc` isn't shareable).
 * - **PDF:** [Print…], the app's print path, which loads every image
 *   first (`printWithImages`).
 *
 * The files are P2.8+'s exports with their images (`documentCopy` in
 * `lib/document-download.ts`, the path web Download takes too), made from
 * the open document; nothing here serialises a document of its own.
 */
import type { Editor } from "@tiptap/core";
import { useEffect, useState } from "react";

import { LibrarySurface } from "@/components/library/library-surface";
import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import type {
  CopyKind,
  DocumentFile,
  ImagesDownload,
} from "@/lib/document-download";
import { fileName } from "@/lib/filenames";
import {
  canShareFile,
  canShareText,
  SEND_COPY,
  shareFile,
  shareText,
} from "@/lib/platform/web/library/phone-share";

const loadDownload = () => import("@/lib/document-download");

/** The open document's editor (Tiptap keeps it on its own element). */
function openEditor(docId: string): Editor | null {
  const dom = document.querySelector(
    `.lw-doc[data-document-id="${CSS.escape(docId)}"] .ProseMirror`,
  ) as (HTMLElement & { editor?: Editor }) | null;
  const editor = dom?.editor ?? null;
  return editor && !editor.isDestroyed ? editor : null;
}

type RowState =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "ready"; file: File; missing: number }
  | { kind: "problem"; text: string };

const asFile = ({ name, blob }: DocumentFile) =>
  new File([blob], name, { type: blob.type });

/** The copy for `kind`, as the row shows it. */
async function prepare(
  docId: string,
  kind: CopyKind,
  title: string,
): Promise<RowState> {
  const editor = openEditor(docId);
  if (!editor) return { kind: "problem", text: SEND_COPY.couldntPrepare };
  const { documentCopy, tooLargeMessage } = await loadDownload();
  let made: ImagesDownload | null = null;
  try {
    made = await documentCopy(editor, kind);
  } catch {
    made = null;
  }
  if (!made) return { kind: "problem", text: SEND_COPY.couldntPrepare };
  if ("tooLarge" in made)
    return { kind: "problem", text: tooLargeMessage(title, made.tooLarge) };
  return { kind: "ready", file: asFile(made.file), missing: made.missing };
}

/** Downloads `file` and says so, naming images that weren't found. */
function download(file: File, missing: number, after?: string): void {
  void loadDownload().then(({ saveDocumentFile, downloadedMessage }) => {
    saveDocumentFile({ name: file.name, blob: file });
    announce(after ?? downloadedMessage(file.name, missing), { done: true });
  });
}

export function SendCopySheet({
  phone,
  docId,
  title,
  onClose,
}: {
  phone: boolean;
  docId: string;
  title: string;
  onClose: () => void;
}) {
  const [html, setHtml] = useState<RowState>({ kind: "idle" });
  const [md, setMd] = useState<RowState>({ kind: "preparing" });
  const [tinydoc, setTinydoc] = useState<RowState>({ kind: "preparing" });
  const [mdText, setMdText] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ row: string; text: string } | null>(
    null,
  );
  const [tinydocDone, setTinydocDone] = useState(false);
  // "Preparing Q4 plan.html…", named as the file will be.
  const nameFor = (kind: CopyKind) => fileName(title, { extension: kind });

  // Markdown and the TinyDocy file are made at once, so their buttons
  // then act inside the tap (a share, a download) with nothing to wait for.
  useEffect(() => {
    let live = true;
    void prepare(docId, "md", title).then((state) => live && setMd(state));
    void prepare(docId, "tinydoc", title).then(
      (state) => live && setTinydoc(state),
    );
    // The text to share or copy: the Markdown on its own, without images.
    void import("@/lib/download/live-markdown").then(({ liveMarkdown }) => {
      const editor = openEditor(docId);
      if (live && editor) setMdText(liveMarkdown(editor));
    });
    return () => {
      live = false;
    };
  }, [docId, title]);

  const prepareHtml = () => {
    setHtml({ kind: "preparing" });
    setProblem(null);
    void prepare(docId, "html", title).then((state) => {
      setHtml(state);
      if (state.kind === "ready") announce(SEND_COPY.ready(state.file.name));
    });
  };

  const copyMarkdown = () => {
    if (!navigator.clipboard?.writeText || mdText === null) {
      setProblem({ row: "md", text: SEND_COPY.noClipboard });
      return;
    }
    navigator.clipboard.writeText(mdText).then(
      () => announce(SEND_COPY.copied),
      () => setProblem({ row: "md", text: SEND_COPY.noClipboard }),
    );
  };

  const htmlReady = html.kind === "ready" ? html : null;
  const htmlShareable =
    htmlReady !== null && canShareFile(navigator, "html", htmlReady.file);
  const mdReady = md.kind === "ready" ? md : null;
  const tinydocReady = tinydoc.kind === "ready" ? tinydoc : null;
  const rowProblem = (row: string) =>
    problem?.row === row ? <p role="alert">{problem.text}</p> : null;
  const stateLine = (state: RowState, kind: CopyKind) =>
    state.kind === "preparing" ? (
      <p role="status">{SEND_COPY.preparing(nameFor(kind))}</p>
    ) : state.kind === "problem" ? (
      <p role="alert">{state.text}</p>
    ) : null;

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
          {stateLine(html, "html")}
          {htmlReady ? (
            <>
              <p role="status">
                {htmlShareable
                  ? SEND_COPY.ready(htmlReady.file.name)
                  : SEND_COPY.cantShare}
              </p>
              {rowProblem("html")}
              <div className="lw-actions">
                {htmlShareable ? (
                  <Button
                    onClick={() =>
                      void shareFile(navigator, htmlReady.file, title).then(
                        (outcome) => {
                          if (outcome === "failed")
                            setProblem({
                              row: "html",
                              text: SEND_COPY.shareFailed,
                            });
                        },
                      )
                    }
                  >
                    Share…
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  onClick={() => download(htmlReady.file, htmlReady.missing)}
                >
                  Download
                </Button>
              </div>
            </>
          ) : null}
        </section>

        <section className="lwp-send-row" data-copy="md" aria-label="Markdown">
          <h3>Markdown</h3>
          {stateLine(md, "md")}
          {rowProblem("md")}
          {mdReady ? (
            <div className="lw-actions">
              {canShareText(navigator) && mdText !== null ? (
                <Button
                  onClick={() =>
                    void shareText(navigator, title, mdText).then((outcome) => {
                      if (outcome === "failed")
                        setProblem({ row: "md", text: SEND_COPY.shareFailed });
                    })
                  }
                >
                  Share as text
                </Button>
              ) : null}
              <Button
                variant="outline"
                onClick={() => download(mdReady.file, mdReady.missing)}
              >
                {mdReady.file.name.endsWith(".zip")
                  ? "Download with images (.zip)"
                  : "Download .md"}
              </Button>
              <Button variant="outline" onClick={copyMarkdown}>
                Copy as Markdown
              </Button>
            </div>
          ) : null}
        </section>

        <section
          className="lwp-send-row"
          data-copy="tinydoc"
          aria-label="TinyDocy document"
        >
          <h3>TinyDocy document</h3>
          {stateLine(tinydoc, "tinydoc")}
          {tinydocReady ? (
            <>
              <div className="lw-actions">
                <Button
                  variant="outline"
                  onClick={() => {
                    download(
                      tinydocReady.file,
                      tinydocReady.missing,
                      SEND_COPY.tinydocDone,
                    );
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
          ) : null}
        </section>

        <section className="lwp-send-row" data-copy="pdf" aria-label="PDF">
          <h3>PDF</h3>
          <div className="lw-actions">
            <Button
              variant="outline"
              onClick={() => {
                onClose();
                // After the sheet has gone, so it isn't printed; images
                // load first (P2.9b+).
                requestAnimationFrame(() =>
                  requestAnimationFrame(
                    () =>
                      void import("@/lib/print-images").then(
                        ({ printWithImages }) => printWithImages(),
                      ),
                  ),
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
