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
 * - `TINYDOCY_TEST_SECRETS=1`: share secrets sealed by {@link testSafeStorage}
 *   instead of `safeStorage`, whose first use on an unsigned macOS build
 *   asks for Keychain access (a dialog a hidden run can't answer).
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
  testSecrets: boolean;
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

/** Test builds only: lets Playwright read main's diagnostics ring. */
export function exposeDiagnostics(ring: unknown): void {
  if (typeof __TINYDOCY_TEST_HOOKS__ === "undefined" || __TINYDOCY_TEST_HOOKS__)
    (globalThis as { __tinydocyDiagnostics?: unknown }).__tinydocyDiagnostics =
      ring;
}
