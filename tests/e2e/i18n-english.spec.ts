/**
 * English stays byte-identical through the L2 sweep (languages design
 * §8.2, L2 exit "no behaviour change in English"): every surface's text
 * and accessible names match `fixtures/i18n-english-strings.json`, taken
 * on `main` before any string moved into `t()`.
 *
 * A sweep check, not a gate on other work: it runs on the sweep's own
 * branches (`feat/l2-*`), locally, and on demand (`I18N_ENGLISH_SNAPSHOT=1`),
 * and is skipped elsewhere in CI, so a PR that adds a button elsewhere
 * isn't failed by it. It runs as macOS (user agent and `userAgentData`),
 * so shortcut hints read the same on every host.
 *
 * A deliberate copy change updates the snapshot in the same PR:
 * `UPDATE_I18N_SNAPSHOT=1 CI= bun playwright test i18n-english --project=chromium`
 * (then `bun biome format --write tests/e2e/fixtures`).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { captureSurfaces, openStringsDoc } from "./helpers/ui-strings";

const SNAPSHOT = join(
  import.meta.dirname,
  "fixtures/i18n-english-strings.json",
);
const UPDATE =
  "UPDATE_I18N_SNAPSHOT=1 CI= bun playwright test i18n-english --project=chromium";
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/** Where the snapshot is checked (see the file comment). */
function snapshotRuns(): boolean {
  const env = process.env;
  if (env.I18N_ENGLISH_SNAPSHOT === "1" || env.UPDATE_I18N_SNAPSHOT === "1") {
    return true;
  }
  if (!env.GITHUB_ACTIONS) return true;
  return (env.GITHUB_HEAD_REF ?? env.GITHUB_REF_NAME ?? "").startsWith(
    "feat/l2-",
  );
}

test.use({ userAgent: MAC_UA });

test("English interface text is unchanged", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "the snapshot is Chromium's");
  test.skip(!snapshotRuns(), "a check for the L2 sweep's branches");
  test.setTimeout(240_000);
  // `isMac()` reads `userAgentData` first; a custom user agent clears it.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "userAgentData", {
      configurable: true,
      get: () => ({ platform: "macOS", mobile: false, brands: [] }),
    });
  });
  await openStringsDoc(page);
  const surfaces = await captureSurfaces(page);
  if (process.env.UPDATE_I18N_SNAPSHOT === "1") {
    writeFileSync(SNAPSHOT, `${JSON.stringify(surfaces, null, 2)}\n`);
    return;
  }
  const expected = JSON.parse(readFileSync(SNAPSHOT, "utf8"));
  for (const name of Object.keys({ ...expected, ...surfaces })) {
    expect(
      surfaces[name],
      `English changed on surface ${name}. If the change is deliberate, run: ${UPDATE}`,
    ).toEqual(expected[name]);
  }
});
