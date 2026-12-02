/**
 * Preloaded by `bun test` (bunfig.toml `[test] preload`): a happy-dom
 * window for the component, hook and editor tests.
 *
 * The Fetch API, WebSocket, abort and timer globals stay Bun's: server-side
 * code (Hocuspocus, SQLite, service-worker routing) runs on them in
 * production, and Bun's fake timers patch them. The DOM, including Blob,
 * File and Event, is happy-dom's, and so is `window.setTimeout`, which fake
 * timers do not control.
 */
import { afterEach } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";

const NATIVE_GLOBALS = [
  "fetch",
  "Request",
  "Response",
  "Headers",
  "FormData",
  "URL",
  "WebSocket",
  "AbortController",
  "AbortSignal",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
] as const;

const natives = NATIVE_GLOBALS.map((key) => [key, globalThis[key]] as const);
// Every synchronous request (a sync XMLHttpRequest) gets a 404, in process.
// happy-dom would otherwise send it from a child Bun process, which crashes
// on the refused connection (nothing listens on http://localhost) and prints
// an AggregateError into the run. No app code uses sync XHR; the caller is
// the source-map-support that `@playwright/test` bundles, which, with a
// `window` present, fetches the source map of every stack frame it formats
// (tests/unit/ci/quarantine.test.ts imports the Playwright configs).
GlobalRegistrator.register({
  url: "http://localhost/",
  settings: {
    fetch: {
      interceptor: {
        beforeSyncRequest: ({ request, window }) => ({
          status: 404,
          statusText: "Not Found",
          ok: false,
          url: request.url,
          redirected: false,
          headers: new window.Headers(),
          body: null,
        }),
      },
    },
  },
});
for (const [key, value] of natives) {
  Object.assign(globalThis, { [key]: value });
}

afterEach(() => {
  localStorage.clear();
});
