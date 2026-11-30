/**
 * Zip archives for the web library's **Export all** and **Import** (web
 * library §6.1, §6.4; W7), on `fflate`, loaded lazily: nothing here is in
 * any first-load chunk, and the sandbox never imports it.
 *
 * **Writing** ({@link createZipWriter}) streams: each file is deflated and
 * handed to the sink before the next one is added, and `add` waits for the
 * sink, so memory stays near the largest file. Paths are checked with the
 * same rules the reader enforces, so we never write an archive we refuse.
 *
 * **Reading** ({@link readZipEntries}) treats the archive as hostile:
 * - every entry name must be a relative path of safe segments
 *   ({@link checkArchivePath}): no absolute or drive paths, no `..`, no
 *   backslashes, controls or empty segments, bounded length and depth;
 * - at most `maxEntries` files, each at most `maxEntryBytes` and all
 *   together at most `maxTotalBytes`, counted on the **inflated** bytes as
 *   they come out (a header's claimed size is never trusted), so a zip
 *   bomb stops at the first byte over a cap;
 * - an entry that inflates to more than `maxRatio` times its compressed
 *   size (when the header gives it) is refused as a bomb;
 * - duplicate paths and unknown compression methods are
 *   refused, and macOS `__MACOSX/` and `.DS_Store` litter is skipped. An
 *   encrypted entry inflates to an error (`corrupt`) or, when stored, to
 *   ciphertext that the `.tinydoc` and Markdown readers refuse.
 * Entries are yielded one at a time, after the next chunk of input is read
 * only once the consumer took the previous ones, so an import never holds
 * more than one chunk of input and the entries of that chunk.
 */
import type * as Fflate from "fflate";

let fflate: Promise<typeof Fflate> | null = null;

/** `fflate`, imported on first use. */
export function loadFflate(): Promise<typeof Fflate> {
  fflate ??= import("fflate");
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

// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
const CONTROL = /[\u0000-\u001F\u007F]/;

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
  /** A compression method other than stored or deflate. */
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

/** fflate's default: a good balance for Yjs states and Markdown. */
const DEFLATE_LEVEL = 6;

/**
 * A streaming zip writer over `sink`. Files are added one at a time; each
 * `add` resolves once its bytes reached the sink, so a slow disk throttles
 * the export instead of filling memory.
 */
export async function createZipWriter(sink: ZipSink): Promise<ZipWriter> {
  const { Zip, ZipDeflate, ZipPassThrough } = await loadFflate();
  let failure: unknown = null;
  let closed = false;
  // Sink writes, in order; `add` and `finish` wait on the tail.
  let tail: Promise<void> = Promise.resolve();
  const enqueue = (chunk: Uint8Array) => {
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
      if (paths.has(path)) throw new ZipError("duplicate_path", path);
      paths.add(path);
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
 * and still bounded work. Yjs states and Markdown deflate about 3–10×, so
 * 200× on anything over 1 MiB is a bomb.
 */
export const ZIP_IMPORT_LIMITS: ZipLimits = {
  maxEntries: 60_000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxRatio: 200,
  ratioFloorBytes: 1024 * 1024,
};

export type ZipEntry = { path: string; data: Uint8Array };

/** Where the reader gets its input: a `Blob`'s stream, or bytes in memory. */
export type ZipInput = Blob | Uint8Array;

const IGNORED = /(^|\/)(__MACOSX\/|\.DS_Store$)/;

async function* chunksOf(
  input: ZipInput,
  size = 1024 * 1024,
): AsyncGenerator<Uint8Array> {
  if (input instanceof Uint8Array) {
    for (let at = 0; at < input.length; at += size)
      yield input.subarray(at, at + size);
    return;
  }
  const reader = input.stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * The archive's files, in order, as they inflate. Throws {@link ZipError}
 * on the first problem; files yielded before it were whole and checked.
 * Stopping the loop early stops reading.
 */
export async function* readZipEntries(
  input: ZipInput,
  limits: ZipLimits = ZIP_IMPORT_LIMITS,
): AsyncGenerator<ZipEntry> {
  const { Unzip, UnzipInflate, UnzipPassThrough } = await loadFflate();
  const ready: ZipEntry[] = [];
  const seen = new Set<string>();
  let failure: ZipError | null = null;
  let entries = 0;
  let total = 0;
  let sawEntry = false;
  let pending = 0;

  const fail = (error: ZipError) => {
    failure ??= error;
  };

  const unzip = new Unzip((file) => {
    sawEntry = true;
    if (failure) return;
    if (file.name.endsWith("/") && checkArchivePath(file.name) === null) return; // a directory entry
    if (IGNORED.test(file.name)) return;
    if (checkArchivePath(file.name) !== null) {
      fail(new ZipError("unsafe_path", file.name.slice(0, 200)));
      return;
    }
    if (seen.has(file.name)) {
      fail(new ZipError("duplicate_path", file.name));
      return;
    }
    seen.add(file.name);
    entries += 1;
    if (entries > limits.maxEntries) {
      fail(new ZipError("too_many_entries"));
      return;
    }
    if (file.compression !== 0 && file.compression !== 8) {
      fail(new ZipError("unsupported", `compression ${file.compression}`));
      return;
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    pending += 1;
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      if (error) {
        fail(new ZipError("corrupt", error.message));
        return;
      }
      size += chunk.length;
      total += chunk.length;
      if (size > limits.maxEntryBytes) {
        fail(new ZipError("entry_too_large", file.name));
        file.terminate();
        return;
      }
      if (total > limits.maxTotalBytes) {
        fail(new ZipError("too_large"));
        file.terminate();
        return;
      }
      if (
        file.size !== undefined &&
        size > limits.ratioFloorBytes &&
        size > file.size * limits.maxRatio
      ) {
        fail(new ZipError("bomb", file.name));
        file.terminate();
        return;
      }
      if (chunk.length > 0) parts.push(chunk);
      if (!final) return;
      pending -= 1;
      if (
        file.originalSize !== undefined &&
        file.originalSize !== size &&
        file.size !== undefined
      ) {
        fail(new ZipError("corrupt", `${file.name}: size mismatch`));
        return;
      }
      ready.push({ path: file.name, data: join(parts, size) });
    };
    try {
      file.start();
    } catch (error) {
      fail(new ZipError("unsupported", (error as Error).message));
    }
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);

  let first = true;
  for await (const chunk of chunksOf(input)) {
    if (first) {
      first = false;
      if (!startsLikeZip(chunk)) throw new ZipError("corrupt", "not a zip");
    }
    try {
      unzip.push(chunk);
    } catch (error) {
      fail(new ZipError("corrupt", (error as Error).message));
    }
    if (failure) throw failure;
    while (ready.length > 0) yield ready.shift() as ZipEntry;
  }
  if (first) throw new ZipError("corrupt", "empty");
  try {
    unzip.push(new Uint8Array(0), true);
  } catch (error) {
    fail(new ZipError("corrupt", (error as Error).message));
  }
  if (failure) throw failure;
  if (pending > 0) throw new ZipError("corrupt", "truncated entry");
  if (!sawEntry) throw new ZipError("corrupt", "no entries");
  while (ready.length > 0) yield ready.shift() as ZipEntry;
}

/** A local file header (`PK\3\4`) or an empty archive (`PK\5\6`). */
function startsLikeZip(chunk: Uint8Array): boolean {
  return (
    chunk.length >= 4 &&
    chunk[0] === 0x50 &&
    chunk[1] === 0x4b &&
    ((chunk[2] === 0x03 && chunk[3] === 0x04) ||
      (chunk[2] === 0x05 && chunk[3] === 0x06))
  );
}

function join(parts: readonly Uint8Array[], size: number): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
