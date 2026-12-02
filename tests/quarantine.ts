/**
 * The flake quarantine (test strategy §1.7, Q6; tests/TESTING.md "Flake
 * policy"). A test tagged `@quarantine` leaves every gating project (the
 * configs' `grepInvert`) and runs in the non-gating `quarantine` project
 * and CI job instead, whose summary lists each entry with its expiry.
 *
 * Rules (`tests/unit/ci/quarantine.test.ts` enforces them):
 * - Every tagged test has an entry here, and every entry has its tag.
 * - At most `MAX_QUARANTINED` entries, each for at most `MAX_DAYS`.
 * - Nothing on the never-quarantine list (`NEVER_QUARANTINE`).
 *
 * Dependency-free: `scripts/quarantine.ts` reads it before `bun install`.
 */

export type QuarantineEntry = {
  /** The spec file, from the repository root. */
  spec: string;
  /** The tagged test's (or describe's) title, exactly. */
  title: string;
  /** The `flaky` issue: `#123` or its URL. */
  issue: string;
  /** Quarantined on, `YYYY-MM-DD`. */
  since: string;
  /** Fixed or deleted by, `YYYY-MM-DD`: at most `MAX_DAYS` after `since`. */
  until: string;
};

export const QUARANTINE_TAG = "@quarantine";
export const MAX_QUARANTINED = 5;
export const MAX_DAYS = 14;

/**
 * Tests that are never quarantined (§1.7 rule 5): a flake there may be
 * data loss. Path prefixes from the repository root, and a title pattern
 * for the durability T-cases wherever they live.
 */
export const NEVER_QUARANTINE = {
  paths: [
    // Unit, property, contract, refusal-matrix and IPC-fuzz tests: bun test
    // has no tags, and none of them may leave the gate.
    "tests/unit/",
    // Durability soaks (T1–T24) and the load harness.
    "tests/load/",
    "tests/e2e/soak",
    "tests/e2e/yjs-soak/",
    // Quit, offline and hardening: data loss and the Electron security gate.
    "tests/electron/quit",
    "tests/electron/offline.spec.ts",
    "tests/electron/hardening.spec.ts",
  ],
  /** T1–T24 named in a title. */
  title: /\bT(?:[1-9]|1\d|2[0-4])[a-z]?\b/,
} as const;

export const QUARANTINE: QuarantineEntry[] = [
  {
    spec: "tests/e2e/mobile-bar.spec.ts",
    title:
      "the Aa sheet's Your formats apply with a preview, and Save opens the save view",
    issue: "#380",
    since: "2026-12-01",
    until: "2026-12-15",
  },
  {
    spec: "tests/e2e/share-view.spec.ts",
    title:
      "below the share's schema floor the newer web can't write the marks the floor doesn't know (P4.6)",
    issue: "#387",
    since: "2026-12-02",
    until: "2026-12-16",
  },
];
