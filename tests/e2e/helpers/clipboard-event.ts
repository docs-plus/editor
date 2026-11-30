import type { Page } from "@playwright/test";

/**
 * Dispatches a synthetic `paste` or `copy` event on the editor carrying
 * `data` (format → value) and returns what the handlers left in its
 * DataTransfer (a copy's output). Gecko's `ClipboardEvent` constructor
 * ignores `clipboardData`, so the DataTransfer is attached as an own
 * property instead, which every engine's handlers read.
 */
export function dispatchClipboardEvent(
  page: Page,
  type: "paste" | "copy",
  data: Record<string, string> = {},
): Promise<Record<string, string>> {
  return page.evaluate(
    ({ type, data }) => {
      const transfer = new DataTransfer();
      for (const [format, value] of Object.entries(data)) {
        transfer.setData(format, value);
      }
      const event = new ClipboardEvent(type, {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "clipboardData", { value: transfer });
      document.querySelector(".tiptap")?.dispatchEvent(event);
      return Object.fromEntries(
        transfer.types.map((format) => [format, transfer.getData(format)]),
      );
    },
    { type, data },
  );
}
