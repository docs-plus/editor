/**
 * Zip archives for the web library's **Export all** and **Import** (web
 * library §6.1, §6.4; W7), on `fflate`, loaded lazily: nothing here is in
 * any first-load chunk, and the sandbox never imports it.
 *
 * **Writing** ({@link createZipWriter}) streams: each file is deflated and
 * handed to the sink before the next one is added, and `add` waits for the
 * sink, so memory stays near the largest file. Paths are checked with the
 * same rules the reader enforces, and the writer refuses (with the same
 * error codes) a file that would take the archive past the reader's
 * limits or past 4 GiB (no ZIP64), so we never write an archive we refuse.
 *
 * **Reading** ({@link readZipEntries}) treats the archive as hostile, and
 * uses fflate only for raw DEFLATE: the zip structure is parsed here, from
 * the **central directory**, which is the archive's own index of entries
 * (fflate's streaming `Unzip` follows local headers, and a local header
 * claiming ZIP64 sizes without the extra field made it loop forever).
 * Before a single byte is inflated:
 * - the end record and the central directory must be well formed, within
 *   `maxEntries` and a bounded directory size; ZIP64, encrypted entries
 *   and compression methods other than stored and deflate are refused;
 * - every name must be a safe relative path ({@link checkArchivePath}),
 *   and no two may collide as file names do on macOS and Windows
 *   (case- and normalisation-insensitive);
 * - each entry's declared size is at most `maxEntryBytes`, all of them
 *   together at most `maxTotalBytes`, and each at most `maxRatio` times
 *   its compressed size (once over `ratioFloorBytes`);
 * - entries must lie inside the file, before the directory, without
 *   overlapping (overlapping entries are the classic non-recursive bomb),
 *   and each local header must agree with its directory entry, so a
 *   header smuggled between entries is never read.
 * Then each entry inflates in 16 KiB slices, giving the page its thread
 * back every few milliseconds, and
 * must come out at exactly its declared size with its declared CRC-32:
 * one byte more stops it. Memory is bounded by one entry
 * (`maxEntryBytes`). Directory entries and macOS litter (`__MACOSX/`,
 * `.DS_Store`) are skipped without being inflated.
 */
import type * as Fflate from "fflate";

import { nameKey } from "@/lib/filenames";

let fflate: Promise<typeof Fflate> | null = null;

/** `fflate`, imported on first use (and again after a failed import). */
export function loadFflate(): Promise<typeof Fflate> {
  fflate ??= import("fflate").catch((error: unknown) => {
    fflate = null;
    throw error;
  });
  return fflate;
}

export type ArchivePathProblem =
  | "empty"
  | "absolute"
  | "backslash"
  | "control"
  | "dot_segment"
  | "empty_segment"
  | "too_long"
  | "too_deep";

/** Longest archive path accepted (bytes of UTF-16, ample for 240-char paths). */
export const MAX_ARCHIVE_PATH_CHARS = 1024;
/** Deepest folder nesting accepted. */
export const MAX_ARCHIVE_PATH_DEPTH = 32;

/**
 * C0 and C1 controls, DEL, and the bidi overrides and isolates that make a
 * name display as something else (`exe.txt` shown for `txt.exe`).
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;

/**
 * Why `path` isn't a safe relative archive path, or null when it is. A
 * trailing `/` (a directory entry) is allowed; the reader skips those.
 */
export function checkArchivePath(path: string): ArchivePathProblem | null {
  if (path.length === 0) return "empty";
  if (path.length > MAX_ARCHIVE_PATH_CHARS) return "too_long";
  if (CONTROL.test(path)) return "control";
  if (path.includes("\\")) return "backslash";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "absolute";
  const segments = (path.endsWith("/") ? path.slice(0, -1) : path).split("/");
  if (segments.length > MAX_ARCHIVE_PATH_DEPTH) return "too_deep";
  for (const segment of segments) {
    if (segment.length === 0) return "empty_segment";
    if (segment === "." || segment === "..") return "dot_segment";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Writing

/** Where the archive's bytes go: a file stream, or chunks for a `Blob`. */
export interface ZipSink {
  write(chunk: Uint8Array): Promise<void> | void;
  close(): Promise<void> | void;
  abort?(reason?: unknown): Promise<void> | void;
}

export interface ZipWriter {
  /** Adds one file; resolves once its bytes reached the sink. */
  add(
    path: string,
    data: Uint8Array,
    options?: { compress?: boolean },
  ): Promise<void>;
  /** Writes the central directory and closes the sink. */
  finish(): Promise<void>;
  /** Stops, aborting the sink; later calls reject. */
  abort(reason?: unknown): Promise<void>;
}

export class ZipError extends Error {
  constructor(
    readonly code: ZipErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = "ZipError";
  }
}

export type ZipErrorCode =
  /** Not a zip, or a damaged one. */
  | "corrupt"
  /** ZIP64, an encrypted entry, or a method other than stored or deflate. */
  | "unsupported"
  | "unsafe_path"
  | "duplicate_path"
  | "too_many_entries"
  | "entry_too_large"
  | "too_large"
  /** Inflates far beyond its compressed size. */
  | "bomb"
  /** `abort` was called, or the consumer stopped reading. */
  | "aborted";

/**
 * The archive's size bound without ZIP64, with room left for the largest
 * central directory the reader takes (`MAX_DIRECTORY_BYTES`) and the end
 * record.
 */
export const MAX_ARCHIVE_BYTES = 0xffffffff - 64 * 1024 * 1024 - 22;

/** A file's most bytes in the archive: headers, name, and stored-size data. */
function worstCaseBytes(path: string, size: number): number {
  // Deflate never grows data by more than 5 B per 16 KiB block plus a few.
  return 30 + 16 + path.length * 3 + size + Math.ceil(size / 16384) * 5 + 64;
}

const encoder = new TextEncoder();
const utf8Length = (text: string) => encoder.encode(text).length;

/** fflate's default: a good balance for Yjs states and Markdown. */
const DEFLATE_LEVEL = 6;

/**
 * A streaming zip writer over `sink`. Files are added one at a time; each
 * `add` resolves once its bytes reached the sink, so a slow disk throttles
 * the export instead of filling memory.
 */
export async function createZipWriter(
  sink: ZipSink,
  limits: ZipLimits = ZIP_IMPORT_LIMITS,
): Promise<ZipWriter> {
  const { Zip, ZipDeflate, ZipPassThrough } = await loadFflate();
  let entries = 0;
  let total = 0;
  let written = 0;
  let directory = 0;
  let failure: unknown = null;
  let closed = false;
  // Sink writes, in order; `add` and `finish` wait on the tail.
  let tail: Promise<void> = Promise.resolve();
  const enqueue = (chunk: Uint8Array) => {
    written += chunk.length;
    tail = tail.then(() => (failure ? undefined : sink.write(chunk)));
    tail.catch((error: unknown) => {
      failure ??= error;
    });
  };
  let ended: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    ended = resolve;
  });
  const zip = new Zip((error, chunk, final) => {
    if (error) {
      failure ??= error;
      ended();
      return;
    }
    if (chunk.length > 0) enqueue(chunk);
    if (final) ended();
  });
  const paths = new Set<string>();

  const check = () => {
    if (closed) throw new ZipError("aborted", "the archive is closed");
    if (failure) throw failure;
  };

  return {
    async add(path, data, options = {}) {
      check();
      if (checkArchivePath(path) !== null || path.endsWith("/"))
        throw new ZipError("unsafe_path", path);
      const key = nameKey(path);
      if (paths.has(key)) throw new ZipError("duplicate_path", path);
      // Never write what the reader refuses: its limits, and no ZIP64
      // (offsets and sizes must stay under 4 GiB).
      if (entries + 1 > limits.maxEntries)
        throw new ZipError("too_many_entries");
      if (data.length > limits.maxEntryBytes)
        throw new ZipError("entry_too_large", path);
      if (total + data.length > limits.maxTotalBytes)
        throw new ZipError("too_large");
      if (written + worstCaseBytes(path, data.length) > MAX_ARCHIVE_BYTES)
        throw new ZipError("too_large");
      // The central directory: 46 B plus the name for each entry.
      const record = 46 + utf8Length(path);
      if (directory + record > MAX_DIRECTORY_BYTES)
        throw new ZipError("too_large");
      directory += record;
      paths.add(key);
      entries += 1;
      total += data.length;
      const file =
        options.compress === false
          ? new ZipPassThrough(path)
          : new ZipDeflate(path, { level: DEFLATE_LEVEL });
      zip.add(file);
      file.push(data, true);
      await tail;
      check();
    },
    async finish() {
      check();
      closed = true;
      zip.end();
      await done;
      await tail;
      if (failure) throw failure;
      await sink.close();
    },
    async abort(reason) {
      if (closed) return;
      closed = true;
      failure ??= new ZipError("aborted");
      zip.terminate();
      await tail.catch(() => {});
      await sink.abort?.(reason);
    },
  };
}

/** A sink that collects the archive in memory, for `new Blob(chunks)`. */
export function memorySink(): ZipSink & { chunks: Uint8Array[] } {
  const chunks: Uint8Array[] = [];
  return {
    chunks,
    write(chunk) {
      chunks.push(chunk);
    },
    close() {},
    abort() {
      chunks.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------
// Reading

export type ZipLimits = {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  /** Inflated ÷ compressed, checked once an entry passes `ratioFloorBytes`. */
  maxRatio: number;
  ratioFloorBytes: number;
};

/**
 * Bounds for an imported backup. A 10,000-document library is about
 * 20,000 files plus its images; one `.tinydoc` is at most 64 MiB
 * (`MAX_TINYDOC_FILE_BYTES`); 2 GiB in all is far past any real library
 * and still bounded work. The hard bound is the declared sizes, checked
 * before inflating and enforced byte by byte; the ratio adds a refusal of
 * entries over 64 KiB that inflate 1000× or more, which only runs of one
 * byte do (DEFLATE tops out near 1032×). Real documents, even very
 * repetitive ones, stay far below it.
 */
export const ZIP_IMPORT_LIMITS: ZipLimits = {
  maxEntries: 60_000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxRatio: 1000,
  ratioFloorBytes: 64 * 1024,
};

/** The largest central directory read (60,000 entries at about 100 B each, ×10). */
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
/**
 * Reading goes in slices this big; each is fed to the inflater in
 * `STEP_BYTES` pieces.
 */
const SLICE_BYTES = 16 * 1024;
/** What one inflate step is fed: at most about 1 MiB comes out of it. */
const STEP_BYTES = 1024;
/** The page gets its thread back at least this often during a read. */
const BUSY_MS = 8;

export type ZipEntry = { path: string; data: Uint8Array };

/** Where the reader gets its input: a picked `Blob`, or bytes in memory. */
export type ZipInput = Blob | Uint8Array;

const IGNORED = /(^|\/)(__MACOSX\/|\.DS_Store$)/;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_END64_LOCATOR = 0x07064b50;

/** Random access to the input, as bytes. */
type Reader = {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
};

function readerOf(input: ZipInput): Reader {
  if (input instanceof Uint8Array) {
    return {
      size: input.length,
      read: async (start, end) => input.subarray(start, end),
    };
  }
  return {
    size: input.size,
    read: async (start, end) =>
      new Uint8Array(await input.slice(start, end).arrayBuffer()),
  };
}

type DirectoryEntry = {
  path: string;
  method: number;
  flags: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
  /** The raw name bytes, compared with the local header's. */
  nameBytes: Uint8Array;
};

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** IBM code page 437, bytes 0x80–0xFF (the zip default without bit 11). */
const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

function decodeCp437(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes)
    out += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80];
  return out;
}

/**
 * An entry name. With bit 11 set it must be UTF-8. Without it the spec
 * says CP437, but many tools (macOS Archive Utility among them) write
 * UTF-8 and leave the bit clear: a name that is valid UTF-8 is read as
 * UTF-8, anything else as CP437.
 */
export function decodeName(bytes: Uint8Array, flags: number): string | null {
  try {
    return utf8.decode(bytes);
  } catch {
    return (flags & 0x800) === 0 ? decodeCp437(bytes) : null;
  }
}

/** The end-of-central-directory record: the last one in the final 64 KiB + 22 B. */
async function readEnd(
  reader: Reader,
  limits: ZipLimits,
): Promise<{ count: number; dirSize: number; dirOffset: number }> {
  const tail = Math.min(reader.size, 22 + 0xffff);
  const bytes = await reader.read(reader.size - tail, reader.size);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = bytes.length - 22; at >= 0; at--) {
    if (view.getUint32(at, true) !== SIG_END) continue;
    // The comment must run exactly to the end of the file.
    if (at + 22 + view.getUint16(at + 20, true) !== bytes.length) continue;
    // Another end record inside the comment: readers that take the last
    // signature (JSZip) would see a different archive than this one.
    for (let later = at + 4; later + 4 <= bytes.length; later++)
      if (view.getUint32(later, true) === SIG_END)
        throw new ZipError("corrupt", "a second end record");
    if (at >= 20 && view.getUint32(at - 20, true) === SIG_END64_LOCATOR)
      throw new ZipError("unsupported", "ZIP64");
    const disk = view.getUint16(at + 4, true);
    const dirDisk = view.getUint16(at + 6, true);
    const countHere = view.getUint16(at + 8, true);
    const count = view.getUint16(at + 10, true);
    const dirSize = view.getUint32(at + 12, true);
    const dirOffset = view.getUint32(at + 16, true);
    if (disk !== 0 || dirDisk !== 0 || countHere !== count)
      throw new ZipError("unsupported", "multi-disk archive");
    // Before ZIP64: 65,535 (ZIP64's marker) is more entries than we take.
    if (count > limits.maxEntries) throw new ZipError("too_many_entries");
    if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff)
      throw new ZipError("unsupported", "ZIP64");
    const endAt = reader.size - tail + at;
    if (dirOffset + dirSize !== endAt)
      throw new ZipError("corrupt", "central directory out of place");
    return { count, dirSize, dirOffset };
  }
  throw new ZipError("corrupt", "not a zip");
}

/** The directory is read in batches of this many entries, pacing between. */
const DIRECTORY_BATCH = 1000;

async function readDirectory(
  reader: Reader,
  limits: ZipLimits,
  breathe: () => Promise<void>,
): Promise<{ entries: DirectoryEntry[]; dirOffset: number }> {
  const end = await readEnd(reader, limits);
  if (end.dirSize > MAX_DIRECTORY_BYTES) throw new ZipError("too_large");
  const bytes = await reader.read(end.dirOffset, end.dirOffset + end.dirSize);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: DirectoryEntry[] = [];
  const keys = new Set<string>();
  let total = 0;
  let at = 0;
  for (let n = 0; n < end.count; n++) {
    if (n % DIRECTORY_BATCH === 0) await breathe();
    if (at + 46 > bytes.length || view.getUint32(at, true) !== SIG_CENTRAL)
      throw new ZipError("corrupt", "bad central directory");
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > bytes.length)
      throw new ZipError("corrupt", "bad central directory");
    const nameBytes = bytes.slice(at + 46, at + 46 + nameLength);
    at = next;
    const path = decodeName(nameBytes, flags);
    if (path === null) throw new ZipError("unsafe_path", "name is not UTF-8");
    if (checkArchivePath(path) !== null)
      throw new ZipError("unsafe_path", path.slice(0, 200));
    const key = nameKey(path);
    if (keys.has(key)) throw new ZipError("duplicate_path", path);
    keys.add(key);
    if (flags & 0x1) throw new ZipError("unsupported", "encrypted entry");
    if (method !== 0 && method !== 8)
      throw new ZipError("unsupported", `compression ${method}`);
    if (
      compressed === 0xffffffff ||
      size === 0xffffffff ||
      offset === 0xffffffff
    )
      throw new ZipError("unsupported", "ZIP64");
    const entry = {
      path,
      method,
      flags,
      crc,
      compressed,
      size,
      offset,
      nameBytes,
    };
    entries.push(entry);
    // Directories and macOS litter are never inflated, so never counted.
    if (path.endsWith("/") || IGNORED.test(path)) continue;
    if (size > limits.maxEntryBytes)
      throw new ZipError("entry_too_large", path);
    total += size;
    if (total > limits.maxTotalBytes) throw new ZipError("too_large");
    if (method === 0 && compressed !== size)
      throw new ZipError("corrupt", `${path}: stored size mismatch`);
    if (
      size > limits.ratioFloorBytes &&
      size > Math.max(compressed, 1) * limits.maxRatio
    )
      throw new ZipError("bomb", path);
  }
  // The directory is exactly its entries: readers that keep reading while
  // signatures match would otherwise find more (JSZip does).
  if (at !== bytes.length)
    throw new ZipError("corrupt", "central directory has extra bytes");
  return { entries, dirOffset: end.dirOffset };
}

/**
 * Where an entry's data starts, after checking its local header. Its data
 * must end by `limit`, where the next entry (or the directory) begins.
 */
async function dataStart(
  reader: Reader,
  entry: DirectoryEntry,
  limit: number,
): Promise<number> {
  const head = await reader.read(entry.offset, entry.offset + 30);
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.length < 30 || view.getUint32(0, true) !== SIG_LOCAL)
    throw new ZipError("corrupt", `${entry.path}: no local header`);
  if (view.getUint16(8, true) !== entry.method)
    throw new ZipError("corrupt", `${entry.path}: header disagrees`);
  const nameLength = view.getUint16(26, true);
  const extraLength = view.getUint16(28, true);
  const name = await reader.read(
    entry.offset + 30,
    entry.offset + 30 + nameLength,
  );
  if (
    name.length !== entry.nameBytes.length ||
    name.some((byte, i) => byte !== entry.nameBytes[i])
  )
    throw new ZipError("corrupt", `${entry.path}: header disagrees`);
  const start = entry.offset + 30 + nameLength + extraLength;
  // Overlapping entries are the classic non-recursive bomb.
  if (start + entry.compressed > limit)
    throw new ZipError("bomb", `${entry.path}: overlaps the next entry`);
  return start;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, seed = 0): number {
  let c = ~seed >>> 0;
  for (let i = 0; i < bytes.length; i++)
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/** Gives the page its thread back once `BUSY_MS` of work has run. */
function pacer(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < BUSY_MS) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    since = performance.now();
  };
}

/** One entry's bytes: exactly its declared size and CRC-32, or an error. */
async function inflateEntry(
  reader: Reader,
  entry: DirectoryEntry,
  start: number,
  Inflate: typeof Fflate.Inflate,
  breathe: () => Promise<void>,
): Promise<Uint8Array> {
  const out = new Uint8Array(entry.size);
  let written = 0;
  let crc = 0;
  let over = false;
  let ended = entry.method === 0;
  const take = (chunk: Uint8Array) => {
    out.set(chunk, written);
    written += chunk.length;
    // The checksum runs as the bytes arrive, never over a whole entry.
    crc = crc32(chunk, crc);
  };
  const inflate =
    entry.method === 8
      ? new Inflate((chunk, final) => {
          if (written + chunk.length > out.length) {
            over = true;
            return;
          }
          take(chunk);
          if (final) ended = true;
        })
      : null;
  for (let at = 0; at < entry.compressed; at += SLICE_BYTES) {
    const end = Math.min(at + SLICE_BYTES, entry.compressed);
    const slice = await reader.read(start + at, start + end);
    // Pushed 1 KiB at a time: DEFLATE inflates at most about 1032×, so
    // one step makes at most about 1 MiB, and the page gets its thread
    // back between steps whatever the data is.
    for (let from = 0; from < slice.length; from += STEP_BYTES) {
      const piece = slice.subarray(from, from + STEP_BYTES);
      if (inflate) {
        try {
          inflate.push(
            piece,
            end === entry.compressed && from + STEP_BYTES >= slice.length,
          );
        } catch (error) {
          throw new ZipError(
            "corrupt",
            `${entry.path}: ${(error as Error).message}`,
          );
        }
        // Stops at the first byte past the declared size.
        if (over) throw new ZipError("bomb", entry.path);
      } else {
        take(piece);
      }
      await breathe();
    }
  }
  if (!ended || written !== entry.size)
    throw new ZipError("corrupt", `${entry.path}: size mismatch`);
  if (crc !== entry.crc)
    throw new ZipError("corrupt", `${entry.path}: checksum mismatch`);
  return out;
}

/** An archive whose directory passed every check, ready to inflate. */
type CheckedArchive = {
  reader: Reader;
  Inflate: typeof Fflate.Inflate;
  breathe: () => Promise<void>;
  /** The files to read: no directories or macOS litter, directory order. */
  files: DirectoryEntry[];
  /** Where an entry's data must end: the next entry by offset, or the directory. */
  limitOf(entry: DirectoryEntry): number;
};

/** Every rule that runs before a byte is inflated (see the module comment). */
async function checkArchive(
  input: ZipInput,
  limits: ZipLimits,
): Promise<CheckedArchive> {
  const reader = readerOf(input);
  if (reader.size < 22) throw new ZipError("corrupt", "not a zip");
  const { Inflate } = await loadFflate();
  const breathe = pacer();
  const { entries, dirOffset } = await readDirectory(reader, limits, breathe);
  // Each entry must end where the next one (by offset) or the directory
  // begins.
  const byOffset = [...entries].sort((a, b) => a.offset - b.offset);
  const entryLimits = new Map<DirectoryEntry, number>();
  byOffset.forEach((entry, i) => {
    const next = byOffset[i + 1];
    if (next && next.offset === entry.offset)
      throw new ZipError("bomb", "two entries share their data");
    entryLimits.set(entry, next ? next.offset : dirOffset);
  });
  return {
    reader,
    Inflate,
    breathe,
    files: entries.filter(
      (entry) => !entry.path.endsWith("/") && !IGNORED.test(entry.path),
    ),
    limitOf: (entry) => entryLimits.get(entry) ?? dirOffset,
  };
}

/** One entry, from its checked local header, inflated and checked. */
async function inflateChecked(
  archive: CheckedArchive,
  entry: DirectoryEntry,
  breathe: () => Promise<void>,
): Promise<Uint8Array> {
  const start = await dataStart(archive.reader, entry, archive.limitOf(entry));
  return inflateEntry(archive.reader, entry, start, archive.Inflate, breathe);
}

/**
 * The archive's files, in directory order, each checked and whole. Throws
 * {@link ZipError} before inflating anything when the directory breaks a
 * rule, or at the entry that does; entries yielded before it were whole
 * and checked. Stopping the loop early stops reading.
 */
export async function* readZipEntries(
  input: ZipInput,
  limits: ZipLimits = ZIP_IMPORT_LIMITS,
): AsyncGenerator<ZipEntry> {
  const archive = await checkArchive(input, limits);
  for (const entry of archive.files) {
    // Once per entry: thousands of empty entries never hold the thread.
    await archive.breathe();
    yield {
      path: entry.path,
      data: await inflateChecked(archive, entry, archive.breathe),
    };
  }
}

/** One file of an opened archive, before it is inflated. */
export type ZipListing = { path: string; size: number };

export type OpenedZip = {
  /** The files (no directories or macOS litter), in directory order. */
  files: ZipListing[];
  /** One file, inflated and checked, by its index in `files`. */
  read(index: number): Promise<Uint8Array>;
};

/**
 * The archive's directory, checked as {@link readZipEntries} checks it
 * (every rule runs before anything inflates), with each file inflated
 * only when asked for (IM2: an import reads the documents it converts
 * and the images they use, not every file). Throws {@link ZipError}.
 */
export async function openZip(
  input: ZipInput,
  limits: ZipLimits = ZIP_IMPORT_LIMITS,
): Promise<OpenedZip> {
  const archive = await checkArchive(input, limits);
  return {
    files: archive.files.map((entry) => ({
      path: entry.path,
      size: entry.size,
    })),
    async read(index) {
      const entry = archive.files[index];
      if (!entry) throw new ZipError("corrupt", "no such entry");
      return inflateChecked(archive, entry, pacer());
    },
  };
}
