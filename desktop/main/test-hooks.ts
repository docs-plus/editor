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

/** Test builds only: lets Playwright read main's diagnostics ring. */
export function exposeDiagnostics(ring: unknown): void {
  if (typeof __TINYDOCY_TEST_HOOKS__ === "undefined" || __TINYDOCY_TEST_HOOKS__)
    (globalThis as { __tinydocyDiagnostics?: unknown }).__tinydocyDiagnostics =
      ring;
}
