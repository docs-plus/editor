/**
 * Print with every image (P2.9b+; image store spec §5.4): the page-wide
 * half of `lib/print-images.ts`, mounted once per page by `ThemeRuntime`.
 *
 * - **⌘P / Ctrl+P on a document page (web):** the browser's own print
 *   can't wait for images, so the key runs the app's print instead, which
 *   loads and decodes them first (its chunk is fetched on the key). Pages
 *   without the editor keep the browser's print. A held key's repeats are
 *   ignored, and a second press while one print is under way joins it.
 * - **Any `beforeprint` (the browser's File › Print):** lazy images turn
 *   eager, so their loads at least start; nothing here can wait.
 *
 * Small on purpose: it is in every page's first load.
 */
const EDITOR = ".tiptap";

/** ⌘ on Apple platforms, Ctrl elsewhere (inlined: no shortcut table here). */
const isApple = () =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);

function isPrintKey(event: KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== "p" || event.altKey || event.shiftKey)
    return false;
  return isApple() ? event.metaKey && !event.ctrlKey : event.ctrlKey;
}

export function watchPrintImages(options: { key: boolean }): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isPrintKey(event) || !document.querySelector(EDITOR)) return;
    event.preventDefault();
    // A held key repeats; the print already asked for is running.
    if (event.repeat) return;
    import("@/lib/print-images").then(
      ({ printWithImages }) => printWithImages(),
      () => window.print(),
    );
  };
  const beforePrint = () => {
    for (const img of document.querySelectorAll<HTMLImageElement>(
      `${EDITOR} img[loading="lazy"]`,
    ))
      img.loading = "eager";
  };
  if (options.key) window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("beforeprint", beforePrint);
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("beforeprint", beforePrint);
  };
}
