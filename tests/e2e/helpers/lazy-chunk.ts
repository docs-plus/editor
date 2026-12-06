import type { APIResponse, Page, Route } from "@playwright/test";

/**
 * A string only the chunk that defines each lazy surface contains, under
 * `next dev` (the e2e server). Production minifies these names away.
 */
export const CHUNK_MARKERS = {
  bubble: "function SelectionBubbleView",
  colorPanel: "function ColorPanel",
  insertStep: "function InsertStep",
  palette: "function CommandPalette({",
  engine: "const v11Engine = {",
  menus: "function TurnIntoMenuItems(",
  slashMenu: "function SlashMenu({",
  continueChip: "function ContinueChip(",
  identityDialog: "function UserIdentityDialog(",
} as const;

/**
 * A part of the URL of a lazy surface's own CSS chunk, under `next dev`
 * (the source path). Production hashes these names away.
 */
export const CSS_CHUNK_URLS = {
  colorPanel: "color-panel_scss",
} as const;

/**
 * Text only the ICU formatter's engine (`lib/i18n/message-format.ts`)
 * contains, which survives minification: one of its parse errors. The
 * engine is one small chunk the lazy surfaces share (#404), so the budget
 * tests count it apart and check that it ships once.
 */
export const FORMATTER_ENGINE_MARKER = "offset is not supported";
/** The engine chunk's ceiling (gzip): 2,054 B on 2026-12-02. */
export const FORMATTER_ENGINE_MAX_GZ = 2.5 * 1024;

const CHUNKS = "**/_next/static/chunks/**";

/**
 * Sends the chunk whose body contains `marker` to `onMatch` (to fail or
 * hold it); every other chunk passes through. Chunk URLs are hashed, so the
 * body is the only stable way to find one. Returns a function that removes
 * the route once the handlers in flight have finished: unrouting under one
 * lets Playwright continue its request, and the handler's own fulfil then
 * throws "Route is already handled". A chunk requested while it waits (the
 * idle preloads fetch at any time) passes straight on, and is waited for
 * too: a handler still fetching when the test ends fails it ("Test ended",
 * "Response has been disposed").
 */
export async function interceptChunk(
  page: Page,
  marker: string,
  onMatch: (route: Route, response: APIResponse) => Promise<void>,
): Promise<() => Promise<void>> {
  const inFlight = new Set<Promise<void>>();
  let restoring = false;
  const settle = async () => {
    while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
  };
  const handle = async (route: Route) => {
    if (restoring) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    if ((await response.text()).includes(marker)) {
      await onMatch(route, response);
    } else {
      await route.fulfill({ response });
    }
  };
  const handler = (route: Route) => {
    const run = handle(route).finally(() => inFlight.delete(run));
    inFlight.add(run);
    return run;
  };
  await page.route(CHUNKS, handler);
  return async () => {
    restoring = true;
    await settle();
    await page.unroute(CHUNKS, handler);
    await settle();
  };
}

/**
 * Holds the chunk that defines `marker` until `release()`; `restore()`
 * waits until it has been served. Call before load, so the editor's own
 * preload waits too.
 */
export async function holdChunk(page: Page, marker: string) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const restore = await interceptChunk(
    page,
    marker,
    async (route, response) => {
      await held;
      await route.fulfill({ response });
    },
  );
  return { release, restore };
}

/**
 * How long a test waits for UI that a lazy chunk draws the first time a
 * page opens it (the "/" menu, the shortcut sheet). Under `next dev` on a
 * CI runner every new page fetches the chunk again from a dev server busy
 * with the other workers' pages: the first open usually took 1.3 to 4.5 s
 * and, at the tail, past Playwright's 5 s. Warming the chunk once per
 * worker wouldn't help (each test is a new browser context). A production
 * build serves the chunks prebuilt and cached, so this is test time only.
 */
export const LAZY_CHUNK_TIMEOUT_MS = 15_000;
