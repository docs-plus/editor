/**
 * The desktop window's file operations (P2.8b), as plain async functions
 * over the `DesktopFiles` port. A lazy chunk: the shell `import()`s it on
 * the first Import, Export or Daily Snapshots, so the Markdown parser and
 * the headless schema never load with the window.
 *
 * - **Import** reads each file of a job from main, converts it here
 *   (`lib/import`, the renderer-thread fallback of onboarding §4.6 with
 *   the 5 MiB text cap; IM1 moves Markdown into its killable worker), and
 *   commits the fresh state. Main and the storage worker re-check it.
 * - **Export** encodes from the open document through ProseMirror JSON
 *   into a fresh Y.Doc (SEC-001: never `stateOf`, so deleted text and
 *   other roots stay behind); main adds the `.tinydoc` header.
 * - **Daily snapshots** read one document from each day's copy, read-only.
 */
import type { JSONContent } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import * as Y from "yjs";

import {
  getHeadlessSchema,
  jsonToYDoc,
  yDocToJSON,
} from "@/lib/headless/headless-schema";
import { exportMarkdown } from "@/lib/headless/markdown-export";
import type { Converter, ConvertFailure } from "@/lib/import/convert-client";
import { importKindOf, maxBytesFor } from "@/lib/import/single-file";
import type {
  DesktopFiles,
  ImportJob,
  ImportJobFile,
} from "@/lib/platform/desktop-files";

export type ImportReason = ConvertFailure;

export type ImportProblem = { name: string; message: string };

export type ImportOutcome = {
  /** New documents, in file order. */
  imported: { id: string; name: string }[];
  /** "Open Current" on a backup of a document you have. */
  existing: string[];
  problems: ImportProblem[];
};

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

/** UX §5.4's per-file reasons. */
export function problemMessage(
  file: Pick<ImportJobFile, "name" | "size">,
  reason: ImportReason,
): string {
  switch (reason) {
    case "unsupported":
      return "This file type isn't supported. Use .md, .txt or .tinydoc.";
    case "too_large": {
      const kind = importKindOf(file.name);
      const limit = kind ? megabytes(maxBytesFor(kind)) : "";
      return `Too large to import (${megabytes(file.size)}; the limit is ${limit}).`;
    }
    case "too_slow":
      return "This file took too long to convert.";
    case "too_new":
      return "Made with a newer TinyDocy. Update to import it.";
    case "corrupt":
      return importKindOf(file.name) === "tinydoc"
        ? "This file is damaged or isn't a TinyDocy document."
        : "This file couldn't be read as text.";
    default:
      return "This file couldn't be read.";
  }
}

function reasonOfCode(code: unknown): ImportReason {
  switch (code) {
    case "import_too_large":
    case "document_too_large":
      return "too_large";
    case "unknown_schema":
      return "too_new";
    case "corrupt":
      return "corrupt";
    default:
      return "unreadable";
  }
}

/**
 * Imports every file of `job` into `folderId` (null: the Library root),
 * one at a time. Each file converts in the import worker (`converter`),
 * which is killed after 20 s, never on this thread. Never throws for one
 * file: each problem is collected.
 */
export async function runImportJob(
  files: DesktopFiles,
  job: ImportJob,
  folderId: string | null,
  converter: Converter,
): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { imported: [], existing: [], problems: [] };
  for (const file of job.files) {
    if (file.refused) {
      outcome.problems.push({
        name: file.name,
        message: problemMessage(file, file.refused),
      });
      continue;
    }
    try {
      const bytes = await files.read(job.jobId, file.index);
      // The bytes move to the import worker; keep only their size.
      const size = bytes.byteLength;
      const converted = await converter.convert(file.name, bytes);
      if (!converted.ok) {
        outcome.problems.push({
          name: file.name,
          message: problemMessage({ name: file.name, size }, converted.failure),
        });
        continue;
      }
      const doc = converted.file;
      const result = await files.commit(job.jobId, file.index, {
        title: doc.title.slice(0, 200),
        state: doc.state,
        schema: doc.schema,
        lineage: doc.lineage,
        tags: doc.tags,
        createdAt: doc.createdAt,
        modifiedAt: doc.modifiedAt,
        savedAt: doc.savedAt,
        folderId,
      });
      if (result.outcome === "imported" && result.id)
        outcome.imported.push({ id: result.id, name: file.name });
      else if (result.outcome === "existing" && result.id)
        outcome.existing.push(result.id);
    } catch (error) {
      outcome.problems.push({
        name: file.name,
        message: problemMessage(
          file,
          reasonOfCode((error as { code?: unknown } | null)?.code),
        ),
      });
    }
  }
  return outcome;
}

/** The pill after an import with no problems (UX §5.4). */
export function importedMessage(outcome: ImportOutcome): string | null {
  const count = outcome.imported.length;
  if (count === 0) return null;
  if (count === 1)
    return `Imported “${outcome.imported[0].name}”. The original file isn't changed.`;
  return `Imported ${count} documents. The original files aren't changed.`;
}

/** A document's content as a fresh state: its ProseMirror reading only. */
export function freshState(doc: Y.Doc): Uint8Array {
  const fresh = jsonToYDoc(yDocToJSON(doc));
  try {
    return Y.encodeStateAsUpdate(fresh);
  } finally {
    fresh.destroy();
  }
}

export type ExportMeta = {
  title: string;
  tags: readonly string[];
  createdAt: number | null;
  modifiedAt: number | null;
};

/** The bytes and name `dialog.export` takes for a document. */
export function exportRequest(
  docId: string,
  doc: Y.Doc,
  format: "md" | "tinydoc",
  meta: ExportMeta,
) {
  if (format === "md") {
    const markdown = exportMarkdown(doc, {
      tags: meta.tags,
      createdAt: meta.createdAt,
      modifiedAt: meta.modifiedAt,
    });
    return {
      name: meta.title,
      format,
      data: new TextEncoder().encode(markdown),
    } as const;
  }
  return { name: meta.title, format, data: freshState(doc), docId } as const;
}

export type SnapshotDay = {
  date: string;
  /** Null: the document didn't exist yet that day. */
  json: JSONContent | null;
  /** The same content as the next newer day. */
  unchanged: boolean;
};

/**
 * One document in each daily copy, newest first. A day whose copy can't
 * be read for this document (`not_found`) predates it.
 */
export async function loadSnapshotDays(
  files: DesktopFiles,
  docId: string,
): Promise<SnapshotDay[]> {
  const days = await files.listDays();
  const out: SnapshotDay[] = [];
  let newer: string | null = null;
  for (const date of days) {
    let json: JSONContent | null = null;
    try {
      const state = await files.readDay(date, docId);
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, state);
        json = yDocToJSON(doc);
      } finally {
        doc.destroy();
      }
    } catch {
      json = null;
    }
    const key = json ? JSON.stringify(json) : null;
    out.push({ date, json, unchanged: key !== null && key === newer });
    newer = key;
  }
  return out;
}

/** Media a read-only preview never loads (no request leaves the app). */
const REMOTE = "img, iframe, video, audio, embed, object, source";

/**
 * Renders `json` into `container` as static, inert HTML through the
 * schema's own `toDOM` (no `innerHTML`). Links lose their `href`, and
 * images, embeds and frames become a text placeholder.
 */
export function renderPreview(json: JSONContent, container: HTMLElement) {
  const schema = getHeadlessSchema();
  const node = schema.nodeFromJSON(json);
  const fragment = DOMSerializer.fromSchema(schema).serializeFragment(
    node.content,
    { document: container.ownerDocument },
  );
  for (const element of fragment.querySelectorAll(REMOTE)) {
    const placeholder = container.ownerDocument.createElement("span");
    placeholder.className = "dk-snap-media";
    const alt = element.getAttribute("alt");
    placeholder.textContent =
      element.tagName === "IMG"
        ? alt
          ? `[Image: ${alt}]`
          : "[Image]"
        : "[Embedded media]";
    element.replaceWith(placeholder);
  }
  for (const element of fragment.querySelectorAll("[href], [src], [srcset]")) {
    element.removeAttribute("href");
    element.removeAttribute("src");
    element.removeAttribute("srcset");
  }
  for (const element of fragment.querySelectorAll("[contenteditable]"))
    element.removeAttribute("contenteditable");
  container.replaceChildren(fragment);
}

/** "Today", "Yesterday" or "Wed 12 Nov" for a `YYYY-MM-DD` day. */
export function dayLabel(date: string, today: Date = new Date()): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const start = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const diff = Math.round((start.getTime() - day.getTime()) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** The OS's name for revealing a file (UX §2.2 and §9). */
export function revealLabel(userAgent: string = navigator.userAgent): string {
  if (/Mac/i.test(userAgent)) return "Show in Finder";
  if (/Windows/i.test(userAgent)) return "Show in File Explorer";
  return "Show in Files";
}
