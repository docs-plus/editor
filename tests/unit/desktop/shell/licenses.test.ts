/**
 * #100: third-party licence notices ship outside `app.asar`. electron-builder
 * copies them with `extraResources`; `check-licenses.ts` (desktop-shell.yml)
 * reads them back from each installed app.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  LICENSE_NOTICES,
  LICENSES_DIR,
  licenseProblems,
  resourcesDirOf,
} from "@/desktop/build/licenses";
import { FONT_NOTICES } from "@/lib/font-notices";

const ROOT = resolve(import.meta.dir, "../../../..");
const BUILD = join(ROOT, "desktop/build");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

type ExtraResource = { from: string; to: string; filter: string[] };

test("electron-builder copies every notice, and no dictionary, out of the asar", async () => {
  const config = Bun.YAML.parse(
    await Bun.file(join(BUILD, "electron-builder.yml")).text(),
  ) as { extraResources: ExtraResource[] };
  const entries = config.extraResources.filter((r) =>
    r.to.startsWith(`${LICENSES_DIR}/`),
  );
  expect(entries).toEqual([
    {
      from: "../resources/dictionaries",
      to: "licenses/hunspell-dictionaries",
      filter: ["**/*", "!*.bdic"],
    },
    // #218 review: the bundled page fonts' OFL notices.
    { from: "../resources/fonts", to: "licenses/fonts", filter: ["**/*"] },
  ]);
  for (const { path, source } of LICENSE_NOTICES) {
    // Each notice's repo file is the one its folder copies, at its path.
    const entry = entries.find((r) =>
      `${LICENSES_DIR}/${path}`.startsWith(`${r.to}/`),
    );
    expect(entry).toBeDefined();
    expect(join(BUILD, entry?.from ?? "", path.split("/")[1])).toBe(
      join(ROOT, source),
    );
    expect(await Bun.file(join(ROOT, source)).exists()).toBe(true);
  }
});

test("each bundled font's notice is its package's LICENSE, word for word", async () => {
  const fonts = LICENSE_NOTICES.filter(({ path }) => path.startsWith("fonts/"));
  expect(fonts.map(({ path }) => path)).toEqual(
    FONT_NOTICES.map(({ file }) => `fonts/${file}`),
  );
  for (const { pkg, file } of FONT_NOTICES) {
    const shipped = await Bun.file(
      join(ROOT, "desktop/resources/fonts", file),
    ).text();
    const upstream = await Bun.file(
      join(ROOT, "node_modules", pkg, "LICENSE"),
    ).text();
    expect(shipped).toBe(upstream);
    expect(shipped).toContain("SIL Open Font License");
  }
});

test("the release workflow checks the notices in every installed app", async () => {
  const workflow = await Bun.file(
    join(ROOT, ".github/workflows/desktop-shell.yml"),
  ).text();
  expect(workflow).toContain(
    'bun desktop/build/check-licenses.ts "$RELEASE_FUSE_TARGET"',
  );
});

test("resourcesDirOf finds the resources of a Mac bundle or beside an executable", () => {
  expect(resourcesDirOf("/Applications/TinyDocy.app")).toBe(
    "/Applications/TinyDocy.app/Contents/Resources",
  );
  expect(resourcesDirOf("/opt/TinyDocy/tinydocy")).toBe(
    "/opt/TinyDocy/resources",
  );
});

test("licenseProblems reports a missing or empty notice", () => {
  const resources = mkdtempSync(join(tmpdir(), "tinydocy-licenses-"));
  dirs.push(resources);
  expect(licenseProblems(resources)).toHaveLength(LICENSE_NOTICES.length);
  for (const { path } of LICENSE_NOTICES) {
    const file = join(resources, LICENSES_DIR, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "notice");
  }
  expect(licenseProblems(resources)).toEqual([]);
  const first = LICENSE_NOTICES[0].path;
  writeFileSync(join(resources, LICENSES_DIR, first), "");
  expect(licenseProblems(resources)).toEqual([
    `${LICENSES_DIR}/${first} is empty`,
  ]);
});

test("/licenses shows every bundled font's notice", async () => {
  const page = await Bun.file(join(ROOT, "app/licenses/page.tsx")).text();
  for (const { file } of FONT_NOTICES)
    expect(page).toContain(`"desktop/resources/fonts/${file}"`);
});
