/**
 * Test hooks (SEC-006): environment switches the `electron` specs and the
 * installer self-test use. They exist only in the **test** flavor:
 * `desktop/build/build.ts --flavor release` defines
 * `__TINYDOCY_TEST_HOOKS__` as `false`, so this object folds to `null` and
 * the variable names never reach the release bundle (a build check greps
 * for them). Unbundled (unit tests, dev), the hooks are on.
 *
 * - `TINYDOCY_USER_DATA`: a userData (and library) folder per test.
 * - `TINYDOCY_DIAGNOSTICS_STDOUT=1`: the diagnostics ring on stdout, and on
 *   `globalThis.__tinydocyDiagnostics` for Playwright.
 * - `TINYDOCY_EXTERNAL_OPEN=log`: log links instead of opening a browser.
 * - `TINYDOCY_QUIT_AFTER_READY=1`: start, open the library, quit.
 * - `TINYDOCY_HIDDEN=1`: never show a window (local runs on a desktop).
 * - `TINYDOCY_RATE_WINDOW_MS`: the window of time of "Open in New Window"'s
 *   budget, so a spec can count opens without racing the clock.
 * - `TINYDOCY_REMOTE_IMAGES_ALLOW_HOST=<host:port>`: remote images may be
 *   fetched from that one authority (the spec's local image server), which
 *   the address checks would refuse; any other host is checked as usual.
 * - `TINYDOCY_UPDATE_TEST_FEED`: the update feed a spec serves (P3.3);
 *   without it a test build never checks for updates.
 * - `TINYDOCY_UPDATE_TEST_KEY`: the Linux manifest key that feed signs with.
 * - `TINYDOCY_UPDATE_MANUAL_ONLY=1`: no automatic update checks; only the
 *   ones a spec asks for, so it can count requests without racing a timer.
 * - `TINYDOCY_UPDATE_TEST_PUBLISHER` / `TINYDOCY_UPDATE_TEST_MAC_TEAM_ID`:
 *   a Windows publisher or an Apple Team ID, so a spec runs as a signed
 *   Windows or macOS build (in-app mode).
 * - `TINYDOCY_ONBOARDING=off`: no Playground and no welcome sheet (OB1),
 *   so specs about other things start in an empty library as before.
 * - `TINYDOCY_TEST_SECRETS=1`: share secrets sealed by {@link testSafeStorage}
 *   instead of `safeStorage`, whose first use on an unsigned macOS build
 *   asks for Keychain access (a dialog a hidden run can't answer).
 * - `TINYDOCY_NOTES_VERSIONS_TEST`: a JSON list of versions to treat as
 *   having bundled notes, for the What's New pill (OB3).
 * - `TINYDOCY_SHARE_LINK_HOST`: the link host paired with a local sync
 *   server, so sharing can run against it (`share-endpoint.ts`).
 * - `TINYDOCY_TEST_STRANDED_THREAD=1`: once storage has shut down, quit
 *   leaves a worker thread stuck in one native call, terminated and not
 *   waited for, so `app.exit()` hangs in teardown (#430, see
 *   {@link quitTestHooks}).
 * - `TINYDOCY_TEST_LOCAL_CRASH_DUMPS=1`: on Windows, crash dumps go to
 *   `%LOCALAPPDATA%\TinyDocy\Crashpad` as in a release, even with a test
 *   userData (the spec points `LOCALAPPDATA` at a temporary folder).
 * - `TINYDOCY_TEST_SLOW_BEFORE_EXIT_MS`: quit's `beforeExit` (the updater's
 *   install step) blocks main that long, as a slow AppImage install does,
 *   so a spec can check the exit watcher waits for it (#430).
 * - `TINYDOCY_TEST_LIBRARY_DOWN=1`: library calls are refused until the
 *   spec brings the library up ({@link libraryDown}), so a window's first
 *   load fails and it opens its document with no library (#480).
 */
declare const __TINYDOCY_TEST_HOOKS__: boolean | undefined;

export type TestHooks = {
  userData: string | undefined;
  diagnosticsStdout: boolean;
  externalOpenLogOnly: boolean;
  quitAfterReady: boolean;
  hidden: boolean;
  rateWindowMs: number | undefined;
  remoteImagesAllowHost: string | undefined;
  updateTestFeed: string | undefined;
  updateTestKey: string | undefined;
  updateManualOnly: boolean;
  updateTestPublisher: string | undefined;
  updateTestMacTeamId: string | undefined;
  onboardingOff: boolean;
  testSecrets: boolean;
  notesVersions: string[] | undefined;
  shareLinkHost: string | undefined;
  localCrashDumps: boolean;
};

export const testHooks: TestHooks | null =
  typeof __TINYDOCY_TEST_HOOKS__ === "undefined" || __TINYDOCY_TEST_HOOKS__
    ? {
        userData: process.env.TINYDOCY_USER_DATA || undefined,
        diagnosticsStdout: process.env.TINYDOCY_DIAGNOSTICS_STDOUT === "1",
        externalOpenLogOnly: process.env.TINYDOCY_EXTERNAL_OPEN === "log",
        quitAfterReady: process.env.TINYDOCY_QUIT_AFTER_READY === "1",
        hidden: process.env.TINYDOCY_HIDDEN === "1",
        rateWindowMs:
          Number(process.env.TINYDOCY_RATE_WINDOW_MS) > 0
            ? Number(process.env.TINYDOCY_RATE_WINDOW_MS)
            : undefined,
        remoteImagesAllowHost:
          process.env.TINYDOCY_REMOTE_IMAGES_ALLOW_HOST || undefined,
        updateTestFeed: process.env.TINYDOCY_UPDATE_TEST_FEED || undefined,
        updateTestKey: process.env.TINYDOCY_UPDATE_TEST_KEY || undefined,
        updateManualOnly: process.env.TINYDOCY_UPDATE_MANUAL_ONLY === "1",
        updateTestPublisher:
          process.env.TINYDOCY_UPDATE_TEST_PUBLISHER || undefined,
        updateTestMacTeamId:
          process.env.TINYDOCY_UPDATE_TEST_MAC_TEAM_ID || undefined,
        onboardingOff: process.env.TINYDOCY_ONBOARDING === "off",
        notesVersions: process.env.TINYDOCY_NOTES_VERSIONS_TEST
          ? (JSON.parse(process.env.TINYDOCY_NOTES_VERSIONS_TEST) as string[])
          : undefined,
        testSecrets: process.env.TINYDOCY_TEST_SECRETS === "1",
        shareLinkHost: process.env.TINYDOCY_SHARE_LINK_HOST || undefined,
        localCrashDumps: process.env.TINYDOCY_TEST_LOCAL_CRASH_DUMPS === "1",
      }
    : null;

/**
 * Test builds only: a reversible stand-in for `safeStorage` (not
 * encryption). Folds to `null` in the release flavor, like {@link testHooks}.
 */
export const testSafeStorage =
  typeof __TINYDOCY_TEST_HOOKS__ === "undefined" || __TINYDOCY_TEST_HOOKS__
    ? {
        isEncryptionAvailable: () => true,
        encryptString: (plain: string) =>
          Buffer.from(`test-sealed:${[...plain].reverse().join("")}`),
        decryptString: (sealed: Buffer) =>
          [...sealed.toString().slice("test-sealed:".length)]
            .reverse()
            .join(""),
      }
    : null;

/**
 * Test builds only: a join that never synced dials once
 * `globalThis.__tinydocyJoinHold` (a promise a spec sets through
 * `app.evaluate`) settles, so the spec sees the first-sync skeleton on
 * every run, not only when the runner is slow (`share-join.spec.ts`).
 * Folds to `null` in the release flavor, like {@link testHooks}.
 */
export const joinSyncHold =
  typeof __TINYDOCY_TEST_HOOKS__ === "undefined" || __TINYDOCY_TEST_HOOKS__
    ? (): Promise<void> | undefined =>
        (globalThis as { __tinydocyJoinHold?: Promise<void> })
          .__tinydocyJoinHold
    : null;

/**
 * Test builds only, with `TINYDOCY_TEST_LIBRARY_DOWN=1`: true while every
 * library call (`index.*`) is to be refused as `library_unavailable`, as a
 * storage worker that doesn't answer is, until a spec calls
 * `globalThis.__tinydocyLibraryUp()` through `app.evaluate`. Down from
 * main's start, so a window's first load fails and its document opens
 * with no library (#480). Folds to `null` in the release flavor, like
 * {@link testHooks}.
 */
export const libraryDown: (() => boolean) | null =
  (typeof __TINYDOCY_TEST_HOOKS__ === "undefined" || __TINYDOCY_TEST_HOOKS__) &&
  process.env.TINYDOCY_TEST_LIBRARY_DOWN === "1"
    ? (() => {
        let down = true;
        (
          globalThis as { __tinydocyLibraryUp?: () => void }
        ).__tinydocyLibraryUp = () => {
          down = false;
        };
        return () => down;
      })()
    : null;

/** Test builds only: lets Playwright read main's diagnostics ring. */
export function exposeDiagnostics(ring: unknown): void {
  if (typeof __TINYDOCY_TEST_HOOKS__ === "undefined" || __TINYDOCY_TEST_HOOKS__)
    (globalThis as { __tinydocyDiagnostics?: unknown }).__tinydocyDiagnostics =
      ring;
}

/**
 * Test builds only (#430): quit's two test hooks, `null` in the release
 * flavor like {@link testHooks}.
 *
 * - `afterStorageShutdown`, with `TINYDOCY_TEST_STRANDED_THREAD=1`: what a
 *   storage worker that didn't answer leaves behind. A worker thread runs
 *   one SQLite query that takes minutes and is terminated, not waited for,
 *   as `StorageClient.shutdown` does. A terminate can't interrupt a native
 *   call, so teardown's join of that thread holds `app.exit()` until the
 *   exit watcher kills main. Resolves once the thread is inside the query.
 * - `beforeExit`, with `TINYDOCY_TEST_SLOW_BEFORE_EXIT_MS`: blocks main's
 *   thread that long, as the updater's synchronous AppImage install does.
 */
export const quitTestHooks =
  typeof __TINYDOCY_TEST_HOOKS__ === "undefined" || __TINYDOCY_TEST_HOOKS__
    ? {
        async afterStorageShutdown(): Promise<void> {
          if (process.env.TINYDOCY_TEST_STRANDED_THREAD !== "1") return;
          const { Worker } = await import("node:worker_threads");
          const thread = new Worker(
            `const { DatabaseSync } = require("node:sqlite");
             const db = new DatabaseSync(":memory:");
             require("node:worker_threads").parentPort.postMessage("stuck");
             db.prepare("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 4000000000) SELECT count(*) FROM c").get();`,
            { eval: true },
          );
          await new Promise((resolve) => thread.once("message", resolve));
          // The message is posted just before the query starts.
          await new Promise((resolve) => setTimeout(resolve, 100));
          thread.terminate().catch(() => {});
        },
        beforeExit(): void {
          const ms = Number(process.env.TINYDOCY_TEST_SLOW_BEFORE_EXIT_MS);
          if (!(ms > 0)) return;
          const end = performance.now() + ms;
          while (performance.now() < end) {
            // Busy, like `execFileSync`: no timer or event runs meanwhile.
          }
        },
      }
    : null;
