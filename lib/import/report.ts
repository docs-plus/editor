/**
 * The import report and every import string (onboarding design §5.2), in
 * one pure module shared by the desktop sheets and the web library's
 * dialogs. The report is plain text, so Copy Report copies exactly what
 * the sheet shows.
 */
import { shortDate } from "./dates";
import {
  type EntryKind,
  kindLabelOf,
  MAX_INLINE_IMAGE_CHARS_PER_DOC,
} from "./manifest";

export { shortDate };

export type SkipReason =
  | "unsupported"
  /** Word import is off in this build (IM3 cut). */
  | "docx_off"
  | "too_large"
  | "too_slow"
  | "corrupt"
  | "too_new"
  | "unreadable";

export type SkippedFile = {
  path: string;
  kind: EntryKind;
  reason: SkipReason;
  size: number;
  /** The cap that applied, for `too_large`. */
  limit?: number;
};

export type ImportedDoc = { id: string; path: string; title: string };

export type ImportReport = {
  /** The folder or zip the import came from; null for loose files. */
  label: string | null;
  /** Files considered: documents and skipped files (not images). */
  total: number;
  /** Documents the run set out to import (after duplicate skip). */
  documents: number;
  imported: ImportedDoc[];
  /** "Open Current" on a `.tinydoc` you already have. */
  existing: string[];
  /** The folder made for this import, when one was. */
  folderId: string | null;
  skipped: SkippedFile[];
  /** Imported before and skipped (§4.3). */
  duplicates: number;
  noteLinks: number;
  noteLinkExample: string | null;
  droppedProperties: number;
  droppedTags: number;
  /** Word comments left out (§4.4). */
  wordComments: number;
  /** Tables too long for one piece, split by rows into several. */
  splitTables: number;
  /** Documents whose folders were deeper than the library allows. */
  mergedDocuments: number;
  imagesMissing: number;
  imagesFailed: number;
  /** Left out: past their document's inline image budget. */
  imagesOverBudget: number;
  removedLinks: number;
  removedMedia: number;
  cancelled: boolean;
  /** Stopped because files took too long to convert. */
  stoppedSlow: boolean;
};

export function emptyReport(label: string | null, total: number): ImportReport {
  return {
    label,
    total,
    documents: 0,
    imported: [],
    existing: [],
    folderId: null,
    skipped: [],
    duplicates: 0,
    noteLinks: 0,
    noteLinkExample: null,
    droppedProperties: 0,
    droppedTags: 0,
    wordComments: 0,
    splitTables: 0,
    mergedDocuments: 0,
    imagesMissing: 0,
    imagesFailed: 0,
    imagesOverBudget: 0,
    removedLinks: 0,
    removedMedia: 0,
    cancelled: false,
    stoppedSlow: false,
  };
}

/** The library's folder nesting limit (details §6.1), for the report. */
export const LIBRARY_FOLDER_LEVELS = 4;
/** Above this many unsupported files, the report lists them by kind. */
export const UNSUPPORTED_ONE_BY_ONE = 20;

export function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

const quoted = (name: string) => `“${name}”`;
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** "1 file" / "2 files". */
function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** Why one file wasn't imported, as the report's line ends. */
export function skipMessage(file: SkippedFile): string {
  switch (file.reason) {
    case "unsupported":
      return "this file type isn't supported.";
    case "docx_off":
      return "Word files can't be imported yet.";
    case "too_large":
      return file.limit
        ? `too large to import (${megabytes(file.size)}; the limit is ${megabytes(file.limit)}).`
        : `too large to import (${megabytes(file.size)}).`;
    case "too_slow":
      return "took too long to convert.";
    case "too_new":
      return "made with a newer TinyDocy. Update TinyDocy to import it.";
    case "corrupt":
      if (file.kind === "tinydoc")
        return "damaged, or not a TinyDocy document.";
      if (file.kind === "docx") return "damaged, or not a Word document.";
      return "couldn't be read as text.";
    default:
      return "couldn't be read.";
  }
}

export type ReportLines = {
  title: string;
  /** "Some things were changed to fit TinyDocy:" */
  changed: string[];
  /** "Not imported:" */
  notImported: string[];
};

/** The lines of the "Done with notes" sheet (§5.2). */
export function reportLines(report: ImportReport): ReportLines {
  const imported = report.imported.length + report.existing.length;
  const into = report.label ? ` into ${quoted(report.label)}` : "";
  const title =
    report.total === 1 && imported === 0 && report.skipped.length === 1
      ? `${quoted(baseName(report.skipped[0].path))} wasn't imported.`
      : `Imported ${imported.toLocaleString("en-US")} of ${count(report.total, "file", "files")}${into}.`;

  const changed: string[] = [];
  if (report.noteLinks > 0) {
    const like = report.noteLinkExample
      ? `, like ${report.noteLinkExample}`
      : "";
    changed.push(
      report.noteLinks === 1
        ? `1 link between notes was kept as text${like}.`
        : `${report.noteLinks.toLocaleString("en-US")} links between notes were kept as text${like}.`,
    );
  }
  if (report.wordComments > 0)
    changed.push(
      `${count(report.wordComments, "Word comment", "Word comments")} ${report.wordComments === 1 ? "wasn't" : "weren't"} imported.`,
    );
  if (report.splitTables > 0)
    changed.push(
      `${count(report.splitTables, "long table was", "long tables were")} split into smaller tables.`,
    );
  if (report.droppedProperties > 0)
    changed.push(
      report.droppedProperties === 1
        ? "1 property other than title, tags and dates wasn't imported."
        : `${report.droppedProperties.toLocaleString("en-US")} properties other than title, tags and dates weren't imported.`,
    );
  if (report.droppedTags > 0)
    changed.push(
      `${count(report.droppedTags, "tag was", "tags were")} too long or over 20 per document, and ${report.droppedTags === 1 ? "wasn't" : "weren't"} added.`,
    );
  if (report.mergedDocuments > 0)
    changed.push(
      `Folders deeper than ${LIBRARY_FOLDER_LEVELS} levels were merged into their parent folder (${count(report.mergedDocuments, "document", "documents")}).`,
    );
  if (report.duplicates > 0)
    changed.push(
      report.duplicates === 1
        ? "1 file was imported before, so it was skipped."
        : `${report.duplicates.toLocaleString("en-US")} files were imported before, so they were skipped.`,
    );
  if (report.imagesMissing > 0)
    changed.push(
      `${count(report.imagesMissing, "image wasn't", "images weren't")} found. ${report.imagesMissing === 1 ? "Its place is" : "Their places are"} marked “Image not found”.`,
    );
  if (report.imagesFailed > 0)
    changed.push(
      `${count(report.imagesFailed, "image", "images")} couldn't be read. ${report.imagesFailed === 1 ? "Its place is" : "Their places are"} marked “Image couldn't be read”.`,
    );
  if (report.imagesOverBudget > 0)
    changed.push(
      `${count(report.imagesOverBudget, "image was", "images were")} left out: a document holds at most ${megabytes(MAX_INLINE_IMAGE_CHARS_PER_DOC)} of images. ${report.imagesOverBudget === 1 ? "Its place is" : "Their places are"} marked.`,
    );
  if (report.removedLinks > 0)
    changed.push(
      `${count(report.removedLinks, "link", "links")} to other kinds of addresses (not web or email) ${report.removedLinks === 1 ? "was" : "were"} kept as text.`,
    );
  if (report.removedMedia > 0)
    changed.push(
      `${count(report.removedMedia, "image or embed", "images or embeds")} with an unsupported address ${report.removedMedia === 1 ? "was" : "were"} left out.`,
    );

  const notImported: string[] = [];
  const unsupported = report.skipped.filter((f) => f.reason === "unsupported");
  const others = report.skipped.filter((f) => f.reason !== "unsupported");
  if (unsupported.length > UNSUPPORTED_ONE_BY_ONE) {
    const byKind = new Map<string, number>();
    for (const file of unsupported) {
      const label = kindLabelOf(file.path);
      byKind.set(label, (byKind.get(label) ?? 0) + 1);
    }
    for (const [label, n] of byKind)
      notImported.push(
        `${n.toLocaleString("en-US")} ${n === 1 ? label.replace(/ files$/, " file") : label}: this file type isn't supported.`,
      );
  } else {
    for (const file of unsupported)
      notImported.push(`${baseName(file.path)}: ${skipMessage(file)}`);
  }
  for (const file of others)
    notImported.push(`${baseName(file.path)}: ${skipMessage(file)}`);
  return { title, changed, notImported };
}

/**
 * Whether the import ends with the report sheet rather than a pill.
 * Unsafe link and media addresses alone don't open it (P2.8b keeps the
 * pill for them); they are listed when the sheet opens for another reason.
 */
export function needsReport(report: ImportReport): boolean {
  const lines = reportLines({ ...report, removedLinks: 0, removedMedia: 0 });
  return lines.changed.length > 0 || lines.notImported.length > 0;
}

/** The sheet as plain text, for Copy Report. */
export function reportText(report: ImportReport): string {
  const { title, changed, notImported } = reportLines(report);
  const parts = [title];
  if (changed.length)
    parts.push(
      "",
      "Some things were changed to fit TinyDocy:",
      ...changed.map((line) => `• ${line}`),
    );
  if (notImported.length)
    parts.push("", "Not imported:", ...notImported.map((line) => `• ${line}`));
  return parts.join("\n");
}

/** The pill after an import with nothing to report (§5.2 "Done"). */
export function donePill(report: ImportReport): string | null {
  const n = report.imported.length;
  if (n === 0) return null;
  if (report.label)
    return `Imported ${count(n, "document", "documents")} into ${quoted(report.label)}.`;
  if (n === 1)
    return `Imported ${quoted(baseName(report.imported[0].path))}. The original file isn't changed.`;
  return `Imported ${n.toLocaleString("en-US")} documents. The original files aren't changed.`;
}

/** The "Cancelled" sheet (§5.2). */
export function cancelledLines(report: ImportReport): {
  title: string;
  message: string;
} {
  const n = report.imported.length;
  const into = report.label ? ` into ${quoted(report.label)}` : "";
  const planned = report.documents;
  return {
    title: report.stoppedSlow
      ? "Import stopped: 3 files took too long to convert."
      : "Import stopped.",
    message: `${n.toLocaleString("en-US")} of ${count(Math.max(planned, n), "document", "documents")} ${n === 1 ? "was" : "were"} imported${into}.`,
  };
}

/** The pill after Move Them to Trash (§5.2). */
export function trashedPill(
  report: ImportReport,
  moved: number = report.imported.length,
): string {
  const docs = count(moved, "document", "documents");
  return report.label && report.folderId
    ? `Moved ${quoted(report.label)} and ${docs} to Trash.`
    : `Moved ${docs} to Trash.`;
}

export type PreflightCounts = {
  label: string | null;
  /** Files considered (documents, used images and skipped files). */
  files: number;
  documents: number;
  images: number;
  /** Files that will be skipped, by kind label ("PDF"). */
  skippedKinds: string[];
  skipped: number;
  duplicates: number;
};

/** The "Preflight" sheet (§5.2). */
export function preflightLines(counts: PreflightCounts): {
  title: string;
  message: string;
  bullets: string[];
  duplicates: string | null;
  duplicatesNote: string | null;
} {
  const from = counts.label ? ` from ${quoted(counts.label)}` : "";
  const bullets = [count(counts.documents, "document", "documents")];
  if (counts.images > 0)
    bullets.push(
      `${count(counts.images, "image", "images")} used by ${counts.documents === 1 ? "it" : "them"}`,
    );
  if (counts.skipped > 0) {
    const kinds = counts.skippedKinds.length
      ? ` (${counts.skippedKinds.join(", ")})`
      : "";
    bullets.push(
      `${count(counts.skipped, "file", "files")} will be skipped${kinds}`,
    );
  }
  return {
    title: `Import ${count(counts.files, "file", "files")}${from}?`,
    message: counts.label
      ? `They'll go into a new folder, ${quoted(counts.label)}. The original files aren't changed.`
      : "The original files aren't changed.",
    bullets,
    duplicates:
      counts.duplicates > 0
        ? `${counts.duplicates.toLocaleString("en-US")} of these ${counts.duplicates === 1 ? "was" : "were"} imported before. Import ${counts.duplicates === 1 ? "it" : "them"} again`
        : null,
    duplicatesNote:
      counts.duplicates > 0
        ? "Files changed since the last import come in as new documents. Your earlier copies aren't changed."
        : null,
  };
}

export type ImportRefusal =
  /** `atLeast`: the count stopped there (a zip's directory). */
  | { reason: "too_many_files"; count: number; max: number; atLeast?: boolean }
  | { reason: "too_large"; max: number }
  | { reason: "nothing" }
  | { reason: "damaged" };

/** The refusal sheets (§5.2). */
export function refusalLines(
  label: string,
  refusal: ImportRefusal,
  formats = "Markdown, text and TinyDocy files",
): { title: string; message: string } {
  switch (refusal.reason) {
    case "too_many_files":
      return {
        title: `${quoted(label)} is too large to import at once.`,
        message: `It has ${refusal.atLeast ? "more than " : ""}${refusal.count.toLocaleString("en-US")} files; TinyDocy imports up to ${refusal.max.toLocaleString("en-US")} at a time. Import its folders one by one.`,
      };
    case "too_large":
      return {
        title: `${quoted(label)} is too large to import.`,
        message: `It holds more than ${refusal.max >= 1024 ** 3 ? `${Math.round(refusal.max / 1024 ** 3)} GB` : megabytes(refusal.max)}.`,
      };
    case "damaged":
      return {
        title: `${quoted(label)} can't be imported.`,
        message:
          "It's damaged, or it's built in a way TinyDocy doesn't open for safety.",
      };
    default:
      return {
        title: `Nothing in ${quoted(label)} can be imported.`,
        message: `TinyDocy imports ${formats}.`,
      };
  }
}

/** The "Already imported, single file" sheet (§5.2). */
export function alreadyImportedLines(
  name: string,
  title: string,
  importedAt: number | null,
  now: number = Date.now(),
): { title: string; message: string } {
  const on = importedAt ? ` on ${shortDate(importedAt, now)}` : "";
  return {
    title: `${quoted(name)} was imported before, as ${quoted(title || "Untitled")}${on}.`,
    message: "Open it, or import the file again as a new document.",
  };
}
