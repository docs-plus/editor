/**
 * Print loads every image first (image store spec §5.4 "Print", details
 * spec E6; P2.9b+). A `beforeprint` handler can't wait, so the app's own
 * print paths (Print…, Send a Copy › Print or Save as PDF, and ⌘P / Ctrl+P
 * on the web) call {@link printWithImages}, which:
 *
 * 1. turns every lazy `<img>` eager, so an image the browser was saving
 *    for later (far down, or in a `content-visibility: auto` block that
 *    never rendered) starts loading now;
 * 2. waits for image views still resolving (the kit's loading shell,
 *    `data-hm-loading="pending"`: an `asset:` image whose bytes are on
 *    their way, desktop `ensure` or the web's object-URL cache);
 * 3. awaits `img.decode()` for every image, so the print snapshot has its
 *    pixels;
 *
 * then calls `window.print()`. All of it is bounded by
 * {@link PRINT_IMAGE_WAIT_MS}: an image that never arrives prints as its
 * sized placeholder with its state text, and the print still opens. The
 * print stylesheet already lifts `content-visibility` (screen-only rule).
 *
 * `beforeprint` from elsewhere (the browser's File › Print) gets
 * {@link eagerImages} only: it starts the loads it can't wait for.
 *
 * Lazy: the print action's chunk and the web's ⌘P listener import it.
 */
import { announce } from "@/lib/announce";
import { closingSurface, whenGone } from "@/lib/when-gone";

/** The longest a print waits for images before it opens anyway. */
export const PRINT_IMAGE_WAIT_MS = 10_000;
/** After this long a pill says why the print dialog hasn't opened yet. */
const NOTICE_AFTER_MS = 400;
const POLL_MS = 50;

const PENDING = '[data-hm-loading="pending"]';

/** The printed document, else the whole page. */
function printRoot(): ParentNode {
  return document.querySelector(".tiptap") ?? document;
}

/** Every lazy image under `root` loads now. Returns how many changed. */
export function eagerImages(root: ParentNode = printRoot()): number {
  let changed = 0;
  for (const img of root.querySelectorAll<HTMLImageElement>(
    'img[loading="lazy"]',
  )) {
    img.loading = "eager";
    changed += 1;
  }
  return changed;
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Resolves once every image under `root` has loaded and decoded (or
 * failed), or at `deadline` (`performance.now()` time). True when nothing
 * was still pending at the end.
 */
export async function loadImagesForPrint(
  root: ParentNode = printRoot(),
  deadline: number = performance.now() + PRINT_IMAGE_WAIT_MS,
): Promise<boolean> {
  eagerImages(root);
  while (root.querySelector(PENDING) && performance.now() < deadline) {
    await sleep(POLL_MS);
    // A view that resolved rebuilt its `<img>`: lazy again, maybe.
    eagerImages(root);
  }
  const images = [...root.querySelectorAll<HTMLImageElement>("img[src]")];
  const decoded = Promise.all(
    images.map((img) => img.decode().catch(() => undefined)),
  );
  const left = Math.max(0, deadline - performance.now());
  const settled = await Promise.race([
    decoded.then(() => true),
    sleep(left).then(() => false),
  ]);
  return settled && !root.querySelector(PENDING);
}

let inFlight: Promise<void> | null = null;

/**
 * The app's print: images first, then the OS print dialog. A pill appears
 * when the wait is long enough to notice. One print at a time: a second
 * request while one is loading images or showing the dialog (another ⌘P,
 * a menu item) joins it instead of opening a second dialog.
 */
export function printWithImages(): Promise<void> {
  inFlight ??= (async () => {
    const notice = setTimeout(
      () => announce("Loading images to print…"),
      NOTICE_AFTER_MS,
    );
    try {
      await loadImagesForPrint();
    } finally {
      clearTimeout(notice);
    }
    window.print();
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * Print from a menu, sheet or palette (Print…, File › Print…): once the
 * surface that ran it has gone, so it never prints open (the palette hands
 * focus back before it runs), then {@link printWithImages}.
 */
export function printWhenClosed(): Promise<void> {
  const closing =
    closingSurface() ?? document.querySelector("[data-command-palette]");
  return whenGone(closing).then(() => printWithImages());
}
