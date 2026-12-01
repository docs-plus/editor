/**
 * Send a Copy (details spec §8.1, P2.8+): the document's ⋯ menu asks the
 * desktop window to export, copy or share the document on screen. A
 * `window` event, so the menu chunk imports nothing from the desktop shell
 * (as Version History… does).
 *
 * The event, its detail, the item order and the dispatch: no imports.
 * The labels are the UI's (`components/smart-toolbar/send-copy-ui.ts`).
 */

export const SEND_COPY_EVENT = "tinydocy:send-copy";

/** Export as a file, Copy as Markdown, or the macOS Share menu. */
export type SendCopyKind = "md" | "html" | "tinydoc" | "copyMarkdown" | "share";

export type SendCopyDetail = { kind: SendCopyKind };

/** The exports and copy, in menu order (⋯ submenu and the phone sheet). */
export const SEND_COPY_ITEMS: readonly SendCopyKind[] = [
  "md",
  "html",
  "tinydoc",
  "copyMarkdown",
];

/** Asks the desktop shell to send the document on screen. */
export function requestSendCopy(kind: SendCopyKind): void {
  window.dispatchEvent(
    new CustomEvent<SendCopyDetail>(SEND_COPY_EVENT, { detail: { kind } }),
  );
}
