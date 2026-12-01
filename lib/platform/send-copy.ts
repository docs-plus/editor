/**
 * Send a Copy (details spec §8.1, P2.8+): the document's ⋯ menu asks the
 * desktop window to export, copy or share the document on screen. A
 * `window` event, so the menu chunk imports nothing from the desktop shell
 * (as Version History… does).
 *
 * The event, its detail, the item labels and the dispatch: no imports.
 */

export const SEND_COPY_EVENT = "tinydocy:send-copy";

/** Export as a file, Copy as Markdown, or the macOS Share menu. */
export type SendCopyKind = "md" | "html" | "tinydoc" | "copyMarkdown" | "share";

export type SendCopyDetail = { kind: SendCopyKind };

/** The note Send a Copy shows (details spec §8.1). */
export const SEND_COPY_NOTE = "A copy won't get your later changes.";

/** The exports and copy, in menu order (⋯ submenu and the phone sheet). */
export const SEND_COPY_ITEMS: readonly (readonly [SendCopyKind, string])[] = [
  ["md", "Markdown (.md)…"],
  ["html", "Web Page (.html)…"],
  ["tinydoc", "TinyDocy Document (.tinydoc)…"],
  ["copyMarkdown", "Copy as Markdown"],
];

/** Asks the desktop shell to send the document on screen. */
export function requestSendCopy(kind: SendCopyKind): void {
  window.dispatchEvent(
    new CustomEvent<SendCopyDetail>(SEND_COPY_EVENT, { detail: { kind } }),
  );
}
