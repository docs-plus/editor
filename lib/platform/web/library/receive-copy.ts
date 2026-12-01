/**
 * The library's side of "Copy to My documents" (web library §5.2, W9). A
 * library window opened by a sandbox tab (named `RECEIVE_WINDOW_NAME`)
 * says `ready` to its opener, addressed to the sandbox's origin, and
 * accepts **one** message:
 *
 * - only with `event.origin` equal to the sandbox's origin,
 * - only with `event.source` equal to `window.opener` (not another window
 *   or frame of that origin),
 * - only in the copy shape (`parseCopyMessage`: bytes within the import
 *   cap, a short plain-text title).
 *
 * Everything else is ignored, never thrown on. After the one message it
 * stops listening and cuts `window.opener`. Nothing is stored until the
 * person says Add; then the bytes go through the `.tinydoc` import path
 * (size guard, schema check, migrations), as a new document with a new
 * lineage that never links back.
 */

import type {
  ConvertFailure,
  WorkerConvertResult,
} from "@/lib/import/convert-client";
import {
  type CopyMessage,
  parseCopyMessage,
} from "@/lib/library/copy-protocol";
import type { DocStore } from "@/lib/platform/doc-store";

import type { IdbDocumentIndex } from "./idb-document-index";

/** The library stops waiting for the sandbox's message after this long. */
export const RECEIVE_TIMEOUT_MS = 60_000;

export type ReceiveOptions = {
  here: Window;
  /** `window.opener`: the sandbox tab, or null (opened any other way). */
  opener: Window | null;
  /** The only origin a copy is accepted from (`sandboxOrigin()`). */
  sandboxOrigin: string;
  timeoutMs?: number;
};

/**
 * Says `ready` to the opener and calls `onCopy` with the first valid copy
 * it sends. Returns the stop function. Does nothing without an opener.
 */
export function receiveCopy(
  onCopy: (copy: CopyMessage) => void,
  {
    here,
    opener,
    sandboxOrigin,
    timeoutMs = RECEIVE_TIMEOUT_MS,
  }: ReceiveOptions,
): () => void {
  if (!opener) return () => {};
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    here.removeEventListener("message", onMessage);
    clearTimeout(timer);
  };
  function onMessage(event: MessageEvent) {
    if (done) return;
    if (event.origin !== sandboxOrigin || event.source !== opener) return;
    const copy = parseCopyMessage(event.data);
    if (!copy) return;
    stop();
    // The handshake is over: this window owes the sandbox nothing more.
    try {
      (here as { opener: Window | null }).opener = null;
    } catch {
      // Some browsers keep it read-only; the listener is gone anyway.
    }
    onCopy(copy);
  }
  const timer = setTimeout(stop, timeoutMs);
  here.addEventListener("message", onMessage);
  try {
    opener.postMessage({ kind: "ready" }, sandboxOrigin);
  } catch {
    stop();
  }
  return stop;
}

export type StoreCopyResult =
  | { ok: true; id: string }
  | { ok: false; failure: ConvertFailure | "unavailable" };

/**
 * Adds a received copy as a new document: converted off the main thread
 * by the `.tinydoc` import path, listed through the index (new id, new
 * lineage), then its content appended once.
 */
export async function storeCopy({
  copy,
  index,
  store,
  convert,
}: {
  copy: CopyMessage;
  index: IdbDocumentIndex;
  store: Pick<DocStore, "append">;
  convert: (name: string, bytes: Uint8Array) => Promise<WorkerConvertResult>;
}): Promise<StoreCopyResult> {
  const result = await convert("copy.tinydoc", copy.bytes);
  if (!result.ok) return { ok: false, failure: result.failure };
  const { file } = result;
  const title = file.title || copy.title;
  const entry = index.create({ title });
  if (!entry) return { ok: false, failure: "unavailable" };
  // The row first: an append needs it.
  await index.settled();
  try {
    await store.append(entry.id, {
      origin: "local",
      update: file.state,
      title,
      schemaTo: file.schema,
    });
  } catch {
    // Listed but empty: take it back out rather than keep a blank copy.
    await index.trash([entry.id]);
    return { ok: false, failure: "unavailable" };
  }
  return { ok: true, id: entry.id };
}
