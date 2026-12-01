import type { Editor } from "@tiptap/core";
import * as Y from "yjs";

import { announce } from "@/lib/announce";
import { COMMENTS_ROOT_NAME, documentOnlyState } from "@/lib/comments/copies";
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { liveMarkdown } from "@/lib/download/live-markdown";
import { fileName } from "@/lib/filenames";
import { documentTitle } from "@/lib/headless/document-text";
import { encodeTinydoc } from "@/lib/tinydoc/format";

/*
 * Web Download (P2.10, local-first design): the open document as a
 * `.tinydoc` or `.md`, made in the browser with no server request, the
 * main offline way into the library (web library §5.2). A lazy chunk,
 * loaded by ⋯ › Document › Download, the palette and the phone sheet, and
 * prefetched when ⋯ or the sheet opens, so it works offline. It shares no
 * module with the editor's chunk group: `yjs` is the app shell's, and the
 * Markdown comes from the open editor (`live-markdown.ts`). The desktop
 * app has no Download: its session refuses downloads until managed export
 * (P2.8) owns them.
 */

export type DownloadKind = "tinydoc" | "md";

export interface DocumentFile {
  name: string;
  blob: Blob;
}

/**
 * The Y.Doc the editor is bound to (the collaboration extension's
 * `document` option), or null. Read from the options, so this chunk
 * needn't import the sync plugin.
 */
function boundDoc(editor: Editor): Y.Doc | null {
  for (const extension of editor.extensionManager.extensions) {
    const document = (extension.options as { document?: unknown } | undefined)
      ?.document;
    if (document instanceof Y.Doc) return document;
  }
  return null;
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * A random v4 UUID. `crypto.randomUUID` exists only in secure contexts
 * (HTTPS, localhost); `getRandomValues` exists everywhere.
 */
export function newLineage(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const id = hex(bytes);
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

/**
 * The file for `kind`, named from the title by the shared filename rule
 * (`lib/filenames.ts`). The `.tinydoc` is the shared `TINYDOC2` codec
 * (`lib/tinydoc/format.ts`, seam S8) around the Yjs state (without
 * comments, which a copy leaves out: comments §6.4), with a
 * new lineage (the sandbox has none; an import is a copy, web library
 * §5.2). The `.md` is P2.8a's Markdown export with its front matter.
 */
export function documentFile(
  editor: Editor,
  kind: DownloadKind,
): DocumentFile | null {
  const name = fileName(documentTitle(editor.state.doc), { extension: kind });
  if (kind === "md") {
    const markdown = liveMarkdown(editor);
    return markdown === null
      ? null
      : {
          name,
          blob: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
        };
  }
  const ydoc = boundDoc(editor);
  if (!ydoc) return null;
  const bytes = encodeTinydoc({
    lineage: newLineage(),
    // A copy leaves its comments out (comments §6.4).
    state: ydoc.share.has(COMMENTS_ROOT_NAME)
      ? documentOnlyState(ydoc)
      : Y.encodeStateAsUpdate(ydoc),
    schema: DOC_SCHEMA,
    // As the desktop export writes it.
    savedAt: Date.now(),
  });
  return {
    name,
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>], {
      type: "application/octet-stream",
    }),
  };
}

/** Saves `file` through the browser's own download. */
function save(file: DocumentFile): void {
  const url = URL.createObjectURL(file.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  // After the browser has started reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const FAILED = "Couldn’t make the file. Try again.";

/**
 * Downloads the open document as `kind` and says so on the status pill.
 * Returns whether a file was made.
 */
export function downloadDocument(editor: Editor, kind: DownloadKind): boolean {
  let file: DocumentFile | null = null;
  try {
    file = documentFile(editor, kind);
  } catch {
    file = null;
  }
  if (!file) {
    announce(FAILED, {
      action: { label: "Retry", run: () => downloadDocument(editor, kind) },
    });
    return false;
  }
  save(file);
  announce(`Downloaded “${file.name}”.`, { done: true });
  return true;
}
