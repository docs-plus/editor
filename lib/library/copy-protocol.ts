/**
 * "Copy to My documents" (web library §5.2, W9): the handshake between a
 * sandbox tab and the library window it opens. Pure and tiny, so both
 * sides share it; the sandbox side never imports the library's storage.
 *
 * 1. The sandbox opens the library from the click, in a window named
 *    {@link RECEIVE_WINDOW_NAME} (a name, never a URL, carries the intent).
 * 2. The library posts `{ kind: "ready" }` to `window.opener`, addressed to
 *    the sandbox's origin only.
 * 3. The sandbox answers once, to the library's origin only and only to the
 *    window it opened: `{ kind: "tinydoc", bytes, title }`, the bytes
 *    transferred.
 * 4. The library accepts one message, only from the sandbox's origin and
 *    only from its opener, checks its shape, then asks the person before it
 *    stores anything (a click in another origin isn't consent to store).
 *
 * Under W-D8 the two are different origins; until the library has its own
 * (D11) both are this site's, and the checks are the same.
 */
import { SITE_URL } from "@/lib/site-config";

import { LIBRARY_PATH } from "./surface";

/** The library window's name: it receives one copy, then forgets it. */
export const RECEIVE_WINDOW_NAME = "tinydocy-receive";

/** The sandbox gives up waiting for the library after this long. */
export const COPY_READY_TIMEOUT_MS = 30_000;

/** The largest copy the library takes: the `.tinydoc` import cap. */
export const MAX_COPY_BYTES = 64 * 1024 * 1024;

/** Titles longer than this are cut (the index keeps 200 characters). */
export const MAX_COPY_TITLE = 200;

export type ReadyMessage = { kind: "ready" };
export type CopyMessage = { kind: "tinydoc"; bytes: Uint8Array; title: string };

/** The library's origin as the sandbox sees it ("" = this site's). */
function configuredLibraryOrigin(): string {
  return process.env.NEXT_PUBLIC_LIBRARY_ORIGIN?.trim() ?? "";
}

/** Where the sandbox opens the library. */
export function libraryOrigin(here: string = location.origin): string {
  return configuredLibraryOrigin() || here;
}

/** The library page the sandbox opens (`/library` redirects on its own host). */
export function libraryReceiveUrl(here: string = location.origin): string {
  return `${libraryOrigin(here)}${LIBRARY_PATH}`;
}

/**
 * The only origin the library accepts a copy from: the sandbox's own when
 * the library has an origin of its own, else this site's.
 */
export function sandboxOrigin(
  here: string = location.origin,
  siteUrl: string = SITE_URL,
): string | null {
  if (!configuredLibraryOrigin()) return here;
  try {
    const origin = new URL(siteUrl).origin;
    return origin === "null" ? null : origin;
  } catch {
    // A misconfigured site URL: listen to nothing rather than anything.
    return null;
  }
}

export function isReadyMessage(data: unknown): data is ReadyMessage {
  return (
    !!data &&
    typeof data === "object" &&
    (data as { kind?: unknown }).kind === "ready"
  );
}

/**
 * The copy in `data`, or null when it isn't one: anything malformed,
 * empty or over {@link MAX_COPY_BYTES} is refused. The title is cut and
 * cleaned of control characters; it is shown as text only.
 */
export function parseCopyMessage(data: unknown): CopyMessage | null {
  if (!data || typeof data !== "object") return null;
  const message = data as Record<string, unknown>;
  if (message.kind !== "tinydoc") return null;
  const raw = message.bytes;
  const bytes =
    raw instanceof Uint8Array
      ? raw
      : raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : null;
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_COPY_BYTES)
    return null;
  if (typeof message.title !== "string") return null;
  const title = message.title
    // Control characters (C0, DEL, C1) and bidi overrides and isolates,
    // which could make the title read as something else.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strips them
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .trim()
    .slice(0, MAX_COPY_TITLE);
  return { kind: "tinydoc", bytes, title };
}
