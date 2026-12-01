import { defineConfig } from "@playwright/test";

// Everything the chromium and firefox projects run: all specs but the soak,
// perf, production-build, desktop, local and library-harness ones, which have
// projects of their own.
const BROWSER_SUITE_IGNORE = [
  "**/soak*.spec.ts",
  "**/yjs-soak/**",
  "**/pwa-offline.spec.ts",
  "**/desktop-seams.spec.ts",
  "**/local/**",
  "**/library-sidebar.spec.ts",
  "**/library-links*.spec.ts",
  "**/library-lists*.spec.ts",
  "**/performance.spec.ts",
  "**/toolbar-perf.spec.ts",
  "**/find-perf.spec.ts",
  "**/page-engine-perf.spec.ts",
  "**/image-asset-encoder-perf.spec.ts",
];

export default defineConfig({
  testDir: "tests/e2e",
  workers: 3,
  reporter: process.env.PLAYWRIGHT_REPORT_FILE
    ? [["list"], ["json", { outputFile: process.env.PLAYWRIGHT_REPORT_FILE }]]
    : "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    headless: true,
    // Only the production-build `pwa` project runs the service worker.
    serviceWorkers: "block",
  },
  projects: [
    {
      name: "chromium",
      testMatch: ["**/*.spec.ts"],
      testIgnore: BROWSER_SUITE_IGNORE,
      use: {
        browserName: "chromium",
        viewport: { width: 1280, height: 720 },
      },
    },
    {
      // Safari's engine, run by hand (CI runs chromium only):
      // `bun playwright test --project=webkit`. Covers the core editing
      // surfaces; tests that drive Chromium's DevTools protocol (heap and
      // listener counts, raw touch events, CPU throttling) skip here.
      name: "webkit",
      testMatch: [
        "**/toolbar*.spec.ts",
        "**/selection-bubble.spec.ts",
        "**/paint-format.spec.ts",
        "**/palette*.spec.ts",
        "**/slash-menu.spec.ts",
        "**/continue-chip.spec.ts",
        "**/action-preview.spec.ts",
        "**/mobile-bar*.spec.ts",
        "**/collaboration.spec.ts",
        "**/editor-leak.spec.ts",
        "**/image-metadata.spec.ts",
        "**/image-asset-encoder.spec.ts",
        "**/image-store-idb.spec.ts",
      ],
      testIgnore: ["**/toolbar-perf.spec.ts"],
      use: {
        browserName: "webkit",
        viewport: { width: 1280, height: 720 },
      },
    },
    {
      // Gecko (test strategy Q7, the one `firefox` project): the chromium
      // suite under Firefox, nightly in CI. Specs that drive Chromium's
      // DevTools protocol or need forced colours or clipboard permissions
      // skip here, each with its reason.
      name: "firefox",
      testMatch: ["**/*.spec.ts"],
      // The phone bar's specs emulate a phone (`isMobile`, a meta viewport),
      // which Playwright's Firefox cannot: phones run on Chromium and WebKit.
      testIgnore: [...BROWSER_SUITE_IGNORE, "**/mobile-bar*.spec.ts"],
      use: {
        browserName: "firefox",
        viewport: { width: 1280, height: 720 },
        // Gecko starts autoscroll on a middle-click over text (Playwright's
        // build turns it on), and the next click only ends it. Specs that
        // middle-click links test our handler, not autoscroll.
        launchOptions: { firefoxUserPrefs: { "general.autoScroll": false } },
      },
    },
    {
      // The typing budget compares timings, so it runs alone: after the
      // chromium suite (when both are selected), on one worker. Run it by
      // itself with `--project=perf --no-deps`.
      name: "perf",
      testMatch: [
        "**/performance.spec.ts",
        "**/toolbar-perf.spec.ts",
        "**/find-perf.spec.ts",
        "**/page-engine-perf.spec.ts",

        "**/image-asset-encoder-perf.spec.ts",
      ],
      dependencies: ["chromium"],
      workers: 1,
      use: {
        browserName: "chromium",
        viewport: { width: 1280, height: 720 },
      },
    },
    {
      // Needs a production build: `bun run build && PORT=3847 bun run start`.
      name: "pwa",
      testMatch: ["**/pwa-offline.spec.ts"],
      workers: 1,
      use: {
        browserName: "chromium",
        baseURL: process.env.PWA_BASE_URL ?? "http://localhost:3847",
        serviceWorkers: "allow",
      },
    },
    {
      // Needs a desktop-flag production build (NEXT_PUBLIC_APP_TARGET=desktop);
      // see the spec's header.
      name: "desktop",
      testMatch: ["**/desktop-seams.spec.ts"],
      use: {
        browserName: "chromium",
        viewport: { width: 1280, height: 720 },
        baseURL: process.env.DESKTOP_BASE_URL ?? "http://localhost:3849",
      },
    },
    {
      // The desktop renderer over the dev bridge, no Hocus (architecture
      // §11): needs a desktop-target dev server; see tests/TESTING.md.
      name: "local",
      testMatch: ["**/local/*.spec.ts"],
      use: {
        browserName: "chromium",
        viewport: { width: 1280, height: 720 },
        baseURL: process.env.LOCAL_BASE_URL ?? "http://localhost:3926",
      },
    },
    {
      // The shared library UI (components/library) on its Bun harness, with
      // no Next.js or Hocus: `bun tests/harness/library/serve.ts` first.
      name: "library",
      testMatch: [
        "**/library-sidebar.spec.ts",
        "**/library-links*.spec.ts",
        "**/library-lists*.spec.ts",
      ],
      use: {
        browserName: "chromium",
        viewport: { width: 1280, height: 800 },
        baseURL: process.env.LIBRARY_BASE_URL ?? "http://127.0.0.1:3871",
      },
    },
    // The library UI on Safari's and Firefox's engines (test strategy Q7):
    // the same specs and harness as `library`. CI runs them in the
    // per-PR "Browsers" job, which is not a required check.
    ...(["webkit", "firefox"] as const).map((browserName) => ({
      name: `library-${browserName}`,
      // Flake quarantine (#344): skip tests tagged @quarantine, as every
      // gating project does; QUARANTINE_LIST=1 lifts it for the listing.
      grepInvert:
        process.env.QUARANTINE_LIST === "1" ? undefined : /@quarantine/,
      testMatch: [
        "**/library-sidebar.spec.ts",
        "**/library-links*.spec.ts",
        "**/library-lists*.spec.ts",
      ],
      use: {
        browserName,
        viewport: { width: 1280, height: 800 },
        baseURL: process.env.LIBRARY_BASE_URL ?? "http://127.0.0.1:3871",
        ...(browserName === "firefox"
          ? {
              launchOptions: {
                firefoxUserPrefs: { "general.autoScroll": false },
              },
            }
          : {}),
        // Playwright's WebKit sends a Mac user agent on every OS, so off a
        // Mac the app would take ⌘ shortcuts while `ControlOrMeta` presses
        // Ctrl. Off a Mac it says what it is, as GNOME Web does.
        ...(browserName === "webkit" && process.platform !== "darwin"
          ? {
              userAgent:
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
            }
          : {}),
      },
    })),
    {
      name: "soak",
      testMatch: ["**/soak.spec.ts", "**/soak-collab.spec.ts"],
      use: { browserName: "chromium" },
      timeout: 2_400_000,
    },
    {
      name: "yjs-soak",
      testMatch: ["**/yjs-soak/**"],
      use: { browserName: "chromium" },
      timeout: 900_000,
      workers: 1,
    },
  ],
  webServer: process.env.CI
    ? {
        command:
          "DOC_CREATION_RATE_LIMIT=2000 WS_CONNECTION_LIMIT=200 WS_SOCKETS_PER_IP=600 WS_UPGRADE_RATE_LIMIT=6000 HOCUS_THROTTLE=0 make dev",
        url: process.env.E2E_BASE_URL ?? "http://localhost:3000",
        timeout: 60_000,
      }
    : undefined,
});
