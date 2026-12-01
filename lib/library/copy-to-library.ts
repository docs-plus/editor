/**
 * The sandbox's side of "Copy to My documents" (web library §5.2, W9): a
 * lazy chunk, loaded after the click opened the library window. It waits
 * for that window's `ready`, from the library's origin only, then sends
 * the document once as a `.tinydoc` made in the page (no server request),
 * addressed to the library's origin only and with its bytes transferred.
 */
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { encodeTinydoc } from "@/lib/tinydoc/format";

import {
  COPY_READY_TIMEOUT_MS,
  isReadyMessage,
  libraryOrigin,
} from "./copy-protocol";

export type CopyOutcome =
  /** Sent: the library asks the person, then stores it. */
  | "sent"
  /** The browser blocked the window. */
  | "blocked"
  /** The library never answered (closed, offline, turned off). */
  | "timeout";

export type CopyInput = { state: Uint8Array; title: string };

/**
 * Sends `copy` to `target`, the library window this click opened. `here`
 * and `timeoutMs` are test seams.
 */
export function sendCopy(
  target: Window | null,
  copy: CopyInput,
  {
    here = window,
    timeoutMs = COPY_READY_TIMEOUT_MS,
  }: { here?: Window; timeoutMs?: number } = {},
): Promise<CopyOutcome> {
  if (!target) return Promise.resolve("blocked");
  const origin = libraryOrigin(here.location.origin);
  return new Promise<CopyOutcome>((resolve) => {
    const finish = (outcome: CopyOutcome) => {
      here.removeEventListener("message", onMessage);
      clearTimeout(timer);
      resolve(outcome);
    };
    const onMessage = (event: MessageEvent) => {
      // Only the window this click opened, on the library's origin.
      if (event.source !== target || event.origin !== origin) return;
      if (!isReadyMessage(event.data)) return;
      const bytes = encodeTinydoc({
        state: copy.state,
        // The copy gets a new lineage in the library (§5.2 step 5).
        lineage: null,
        schema: DOC_SCHEMA,
        savedAt: Date.now(),
      });
      target.postMessage(
        { kind: "tinydoc", bytes, title: copy.title },
        origin,
        [bytes.buffer],
      );
      finish("sent");
    };
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    here.addEventListener("message", onMessage);
  });
}

/**
 * Sends the copy and says how it went in the status pill. On failure it
 * points to the fallback that always works: Download, then Import.
 */
export async function copyToMyDocuments(
  target: Window | null,
  copy: CopyInput,
): Promise<CopyOutcome> {
  const { announce } = await import("@/lib/announce");
  const outcome = await sendCopy(target, copy);
  if (outcome === "blocked") {
    announce(
      "Your browser blocked the My documents window. Allow pop-ups for this site, or download the document and import it in My documents.",
    );
  } else if (outcome === "timeout") {
    announce(
      "My documents didn’t answer. Download the document and import it there instead.",
    );
  }
  return outcome;
}
