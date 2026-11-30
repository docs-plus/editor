/**
 * English stays byte-identical through the L2 sweep (languages design
 * §8.2, L2 exit "no behaviour change in English"): every surface's text
 * and accessible names match `fixtures/i18n-english-strings.json`, taken
 * on `main` before any string moved into `t()`.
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

test("English interface text is unchanged", async ({ page }) => {
  test.setTimeout(120_000);
  await openStringsDoc(page);
  const surfaces = await captureSurfaces(page);
  if (process.env.UPDATE_I18N_SNAPSHOT === "1") {
    writeFileSync(SNAPSHOT, `${JSON.stringify(surfaces, null, 2)}\n`);
    return;
  }
  const expected = JSON.parse(readFileSync(SNAPSHOT, "utf8"));
  for (const name of Object.keys({ ...expected, ...surfaces })) {
    expect(surfaces[name], `surface ${name}`).toEqual(expected[name]);
  }
});
