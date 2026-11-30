/**
 * Moves a library document's inline (`data:`) images into the image store
 * (image store spec §5.5, I9; P2.6c). The bytes must be durable before the
 * reference exists, and hashing and `put` are async, so this can't run in
 * the synchronous open hook. It runs on the session's Y.Doc instead, after
 * the editor binds:
 *
 *   collect each image whose src is a raster data URL (once per URL)
 *   → decode → strip and re-encode (§2.3, `prepareImageAsset`)
 *   → `BlobStore.put(…, "migration")`, durable
 *   → ONE `doc.transact(ASSET_MIGRATION_ORIGIN)` replacing each src that
 *     STILL equals its data URL (a concurrent edit wins)
 *
 * - **One update per run.** The transaction is one Yjs update, stored as a
 *   `"migration"` append; no `UndoManager` tracks the origin, so it is a
 *   forward edit outside undo.
 * - **Idempotent.** A converted image has no data URL left, so a second run
 *   finds nothing and writes nothing.
 * - **Resumable.** A crash before the transaction leaves the document as it
 *   was (the stored bytes are dropped at the next recount and collected
 *   after the grace); a crash after it keeps the conversion. The next open
 *   converts whatever is still inline, and `put` dedupes what was stored.
 * - **Gated** by `canWrite()` (WriteGate), checked just before writing.
 * - Images that can't be converted (an SVG data URL, a broken one, a full
 *   disk) stay inline, and are skipped for the rest of the session.
 * - It runs only in the window holding the document, through its session
 *   (main refuses `asset.put` for any other window), never on the sandbox.
 *
 * Lazy: the desktop host imports it; nothing here is in the editor chunk.
 */
import type * as Y from "yjs";

import { formatAssetRef } from "@/lib/assets/asset-ref";
import { imageElements } from "@/lib/assets/doc-asset-refs";
import type { PreparedAsset } from "@/lib/assets/prepare-image-asset";
import type { BlobStore } from "@/lib/platform/blob-store";
import { ASSET_MIGRATION_ORIGIN } from "@/lib/platform/doc-session";

/** Raster data URLs only: never SVG (I2), which stays inline. */
const RASTER_DATA_URL =
  /^data:(image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|heic|heif))((?:;[^,;]*)*?)(;base64)?,([\s\S]*)$/i;

/** The bytes and declared type of a raster data URL, or null. */
export function decodeDataUrl(src: string): Blob | null {
  const match = RASTER_DATA_URL.exec(src);
  if (!match) return null;
  const [, type, , base64, data] = match;
  try {
    let bytes: Uint8Array<ArrayBuffer>;
    if (base64) {
      const binary = atob(data.replace(/\s+/g, ""));
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(data));
    }
    return new Blob([bytes], {
      type: type.toLowerCase() === "image/jpg" ? "image/jpeg" : type,
    });
  } catch {
    return null;
  }
}

export function isInlineRasterImage(src: unknown): src is string {
  return typeof src === "string" && RASTER_DATA_URL.test(src);
}

export type InlineImageMigrationDeps = {
  docId: string;
  store: BlobStore;
  /** WriteGate: false leaves the document untouched. */
  canWrite(): boolean;
  /** Strip, cap and hash (default: `prepareImageAsset`, loaded lazily). */
  prepare?(file: Blob, signal?: AbortSignal): Promise<PreparedAsset>;
  signal?: AbortSignal;
  /** Data URLs that failed this session: not tried again. */
  skip?: Set<string>;
};

export type InlineImageMigrationResult = {
  /** Image nodes whose src became an asset ref. */
  converted: number;
  /** Distinct data URLs that couldn't be stored (left inline). */
  failed: number;
};

async function defaultPrepare(file: Blob, signal?: AbortSignal) {
  const { prepareImageAsset } = await import("./prepare-image-asset");
  return prepareImageAsset(file, { signal });
}

/** Converts `doc`'s inline images now (see the module comment). */
export async function migrateInlineImages(
  doc: Y.Doc,
  deps: InlineImageMigrationDeps,
): Promise<InlineImageMigrationResult> {
  const prepare = deps.prepare ?? defaultPrepare;
  const urls = new Set<string>();
  for (const { src } of imageElements(doc))
    if (isInlineRasterImage(src) && !deps.skip?.has(src)) urls.add(src);
  if (urls.size === 0 || !deps.canWrite()) return { converted: 0, failed: 0 };

  const refs = new Map<string, string>();
  let failed = 0;
  for (const url of urls) {
    if (deps.signal?.aborted) break;
    try {
      const file = decodeDataUrl(url);
      if (!file) throw new Error("unreadable data URL");
      const prepared = await prepare(file, deps.signal);
      // Durable before the reference exists (§3.2 step 4).
      const { hex } = await deps.store.put(
        deps.docId,
        prepared.bytes,
        prepared.mime,
        "migration",
      );
      refs.set(url, formatAssetRef(hex));
    } catch {
      failed += 1;
      deps.skip?.add(url);
    }
  }
  if (refs.size === 0 || deps.signal?.aborted || !deps.canWrite())
    return { converted: 0, failed };

  let converted = 0;
  doc.transact(() => {
    // Walked again inside the transaction (so only live elements): only a
    // src that still equals its data URL changes, and an edit made
    // meanwhile wins.
    for (const { element, src } of imageElements(doc)) {
      const ref = typeof src === "string" ? refs.get(src) : undefined;
      if (!ref) continue;
      element.setAttribute("src", ref);
      converted += 1;
    }
  }, ASSET_MIGRATION_ORIGIN);
  return { converted, failed };
}

/** `data:image/` in ASCII: an update carrying an inline image has it. */
const MARKER = new TextEncoder().encode("data:image/");

/** Whether `update` may add an inline image (a cheap byte scan). */
export function mayCarryInlineImage(update: Uint8Array): boolean {
  const first = MARKER[0];
  outer: for (let i = update.indexOf(first); i !== -1; ) {
    for (let j = 1; j < MARKER.length; j++) {
      if (update[i + j] !== MARKER[j]) {
        i = update.indexOf(first, i + 1);
        continue outer;
      }
    }
    return true;
  }
  return false;
}

export type InlineImageWatchOptions = Omit<
  InlineImageMigrationDeps,
  "signal" | "skip"
> & {
  /** After an update that may add one (a paste of a data-URL image), default 2 s. */
  debounceMs?: number;
  /** Runs `fn` when the main thread is idle. Default `requestIdleCallback`. */
  scheduleIdle?: (fn: () => void) => void;
  onResult?: (result: InlineImageMigrationResult) => void;
};

function defaultScheduleIdle(fn: () => void): void {
  if (typeof requestIdleCallback === "function")
    requestIdleCallback(() => fn());
  else setTimeout(fn, 0);
}

/**
 * Converts `doc`'s inline images once on idle, then again (debounced)
 * after any update that may carry one, one run at a time. Returns the stop.
 */
export function watchInlineImages(
  doc: Y.Doc,
  options: InlineImageWatchOptions,
): () => void {
  const controller = new AbortController();
  const skip = new Set<string>();
  const scheduleIdle = options.scheduleIdle ?? defaultScheduleIdle;
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const run = () => {
    if (controller.signal.aborted) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    void migrateInlineImages(doc, {
      ...options,
      signal: controller.signal,
      skip,
    })
      .then((result) => options.onResult?.(result))
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (again) {
          again = false;
          run();
        }
      });
  };

  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === ASSET_MIGRATION_ORIGIN || !mayCarryInlineImage(update))
      return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      scheduleIdle(run);
    }, options.debounceMs ?? 2000);
  };

  doc.on("update", onUpdate);
  scheduleIdle(run);
  return () => {
    controller.abort();
    if (timer) clearTimeout(timer);
    doc.off("update", onUpdate);
  };
}
