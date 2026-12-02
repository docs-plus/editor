/**
 * The import manifest (onboarding design §4.3, §4.5, §4.7): what an import
 * source lists before anything is read. Pure, shared by desktop and the
 * web library.
 *
 * - **Paths are names, never places.** A manifest path is the entry's
 *   path relative to what the person chose (a folder, a zip, or nothing
 *   for loose files), `/`-separated and cleaned by {@link cleanImportPath}.
 *   It only ever becomes folder and document titles in the library.
 * - **Kinds come from the extension** ({@link entryKindOf}); the content
 *   is checked again when it is converted (magic bytes for images, UTF-8
 *   for text, the `TINYDOC2` header).
 * - **Limits** ({@link IMPORT_LIMITS}): entries, bytes in all, and bytes
 *   per file by kind. Over the first two the whole import is refused;
 *   over a per-file cap only that file is skipped.
 */
import { cleanText } from "@/lib/clean-text";

export type EntryKind =
  | "markdown"
  | "text"
  | "tinydoc"
  | "docx"
  | "image"
  /** A zip: the import's source itself, never an entry inside one (IM2). */
  | "archive"
  | "unsupported";

/** One file the source can read, by `index`. */
export type ManifestEntry = {
  index: number;
  /** Relative, `/`-separated, cleaned ({@link cleanImportPath}). */
  path: string;
  size: number;
  /** The file's modification time (epoch ms), when the source knows it. */
  modifiedAt: number | null;
};

export type ImportLimits = {
  /** Files listed, skipped ones included. */
  maxEntries: number;
  /** Bytes of every importable file together. */
  maxTotalBytes: number;
  /** A zip file's own size. */
  maxArchiveBytes: number;
};

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/**
 * A zip chosen on desktop crosses from main to the window as one IPC
 * reply, and Chromium caps an IPC message near 256 MiB, so a zip is at
 * most 200 MiB there until `import.read` serves byte ranges (onboarding
 * §4.5 planned 1 GiB; review of #367). The web reads a picked zip
 * directly and keeps 500 MiB.
 */
export const MAX_DESKTOP_ARCHIVE_BYTES = 200 * MiB;

/** Onboarding §4.5: 10,000 entries; 2 GiB on desktop, 500 MiB on the web. */
export const IMPORT_LIMITS = {
  desktop: {
    maxEntries: 10_000,
    maxTotalBytes: 2 * GiB,
    maxArchiveBytes: MAX_DESKTOP_ARCHIVE_BYTES,
  },
  web: {
    maxEntries: 10_000,
    maxTotalBytes: 500 * MiB,
    maxArchiveBytes: 500 * MiB,
  },
} as const satisfies Record<string, ImportLimits>;

/**
 * Per-file caps (onboarding §4.5). Markdown keeps P2.8b's 1 MiB: the
 * tokenizers are quadratic on some inputs, and the killable worker's 20 s
 * budget is sized for it.
 */
export const MAX_BYTES_BY_KIND: Record<
  Exclude<EntryKind, "unsupported">,
  number
> = {
  markdown: 1 * MiB,
  text: 5 * MiB,
  tinydoc: 64 * MiB,
  docx: 50 * MiB,
  image: 20 * MiB,
  // A zip is held once as bytes; on desktop it crosses one IPC reply.
  archive: MAX_DESKTOP_ARCHIVE_BYTES,
};

/**
 * A document's inline images, in data-URL characters: past it, an image is
 * left out with a line saying so, and the document still imports (review
 * of #359). The import guard caps a whole state at 64 MiB.
 */
export const MAX_INLINE_IMAGE_CHARS_PER_DOC = 32 * MiB;

/**
 * What the import worker hands the window's thread per document (review
 * of #359): HTML fragments in all, and the draft's JSON. Markdown can
 * expand (one long reference link used 150,000 times rendered 155 MB of
 * HTML), and both are parsed on the window's thread, so past these a
 * file is too large. Ordinary text, at the 1 MiB Markdown cap, stays well
 * under both.
 */
export const MAX_DRAFT_HTML_CHARS = 2 * MiB;
export const MAX_DRAFT_JSON_CHARS = 8 * MiB;

/**
 * One HTML fragment: the window's thread parses each as one task
 * (sanitiser, then schema), so these hold that task short. The cost
 * follows the elements and attributes, not the bytes (2.6–4 µs per tag
 * here; one element's attributes cost their count squared; every tag
 * costs the depth it is opened at). The worker's scan (`fragmentCost`)
 * holds a fragment to 128 KiB, 3,500 tags and attributes, 256 attributes
 * on one element and 64 levels; a larger block is split between its
 * top-level elements, and a table past these into tables of consecutive
 * rows, its header row repeated while small (`sliceTable`). One other
 * element past these, or one table row (or rows a `rowspan` joins),
 * makes the file too large, as do fragments (slices included) past
 * `MAX_DRAFT_HTML_CHARS`.
 *
 * The parsed fragment is measured again before the schema parse
 * (`sanitize-html.ts`): 64 levels and `MAX_HTML_PARSED_ITEMS` elements
 * and attributes. The parser adds elements of its own (a `tbody` per
 * table, formatting rebuilt in each new paragraph), so a table-heavy
 * fragment at the scan's cap holds about 4,200. Formatting nested in the
 * same formatting is unwrapped.
 *
 * At these caps the worst shape measured takes 20 ms in Chromium on an
 * M-series laptop (rich text 12 ms), and CI runners take 6–7× as long:
 * batch F measured 330 ms there for rich text at the earlier caps
 * (16,000 tags, 50 ms here), past the 300 ms freeze line. The splice
 * yields between fragments (`import-sanitizer.spec.ts`).
 */
export const MAX_HTML_FRAGMENT_CHARS = 128 * 1024;
export const MAX_HTML_FRAGMENT_ITEMS = 3500;
export const MAX_HTML_ELEMENT_ATTRIBUTES = 256;
export const MAX_HTML_FRAGMENT_DEPTH = 64;
export const MAX_HTML_PARSED_ITEMS = 4500;

const KINDS: Record<string, Exclude<EntryKind, "unsupported">> = {
  md: "markdown",
  markdown: "markdown",
  txt: "text",
  tinydoc: "tinydoc",
  docx: "docx",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  zip: "archive",
};

/** Image extensions an import resolves references to. */
export const IMAGE_EXTENSIONS = Object.entries(KINDS)
  .filter(([, kind]) => kind === "image")
  .map(([ext]) => ext);

/** The lower-case extension of a path's last segment, or "". */
export function extensionOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/** The base name of a manifest path. */
export function baseNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The folder part of a manifest path ("" at the top). */
export function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/**
 * The kind an entry's extension says. `docx` is a kind of its own so the
 * report can say why it was skipped while Word import is off (IM3).
 */
export function entryKindOf(path: string): EntryKind {
  return KINDS[extensionOf(path)] ?? "unsupported";
}

export function isDocumentKind(kind: EntryKind): boolean {
  return (
    kind === "markdown" ||
    kind === "text" ||
    kind === "tinydoc" ||
    kind === "docx"
  );
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const DRIVE = /^[A-Za-z]:$/;

/** Most segments a cleaned path keeps (onboarding §4.7: walk depth ≤ 32). */
export const MAX_PATH_SEGMENTS = 32;
/** Longest segment kept, in characters. */
const MAX_SEGMENT_CHARS = 255;

/**
 * A source path as a manifest path (onboarding §4.7, Zip Slip): `\`
 * becomes `/`; empty, `.` and `..` segments, a drive letter and a leading
 * `/` are dropped; NUL, control and bidi-override characters are removed.
 * Null when nothing is left. Never used as a place on disk: only as names.
 */
export function cleanImportPath(raw: string): string | null {
  const segments = raw
    .normalize("NFC")
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment.replace(CONTROL, "").trim())
    .filter(
      (segment, i) =>
        segment !== "" &&
        segment !== "." &&
        segment !== ".." &&
        !(i === 0 && DRIVE.test(segment)),
    )
    .map((segment) => segment.slice(0, MAX_SEGMENT_CHARS));
  if (segments.length === 0 || segments.length > MAX_PATH_SEGMENTS) return null;
  return segments.join("/");
}

const SKIPPED_NAMES = new Set(["__macosx", "thumbs.db", "desktop.ini"]);

/**
 * Entries an import passes over without a word (onboarding §4.3): dot
 * files and folders (`.obsidian/`, `.trash/`, `.git/`, `.DS_Store`),
 * `__MACOSX/`, `Thumbs.db` and `desktop.ini`.
 */
export function isSkippedPath(path: string): boolean {
  return path
    .split("/")
    .some(
      (segment) =>
        segment.startsWith(".") || SKIPPED_NAMES.has(segment.toLowerCase()),
    );
}

/** "PDF files" for the report's unsupported line (onboarding §4.3). */
export function kindLabelOf(path: string): string {
  const ext = extensionOf(path);
  return ext ? `${ext.toUpperCase()} files` : "files without an extension";
}

/**
 * A folder or document name from a manifest segment: the extension (for
 * files) and control characters go; the result is never empty.
 */
export function nameFromSegment(segment: string, isFile: boolean): string {
  const stem = isFile ? segment.replace(/\.[^.]+$/, "") : segment;
  return cleanText(stem) || "Untitled";
}
