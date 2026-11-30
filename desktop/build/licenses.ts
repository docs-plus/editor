/**
 * Third-party licence notices that ship outside `app.asar`, where users
 * can read them (#100). electron-builder copies them with `extraResources`
 * (electron-builder.yml) into `<resources>/licenses/`; `check-licenses.ts`
 * reads them back out of an installed or unpacked app in CI.
 */
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { FONT_NOTICES, FONT_NOTICES_DIR } from "../../lib/font-notices";

/** The folder under the app's resources directory. */
export const LICENSES_DIR = "licenses";

/** Each notice, as `<folder under licenses/>/<file>`, and its repo source. */
export const LICENSE_NOTICES: ReadonlyArray<{ path: string; source: string }> =
  [
    ...[
      "README_en_US.txt",
      "LICENSE.chromium-hunspell-dictionaries",
      "README.chromium",
      "SOURCE.md",
    ].map((file) => ({
      path: `hunspell-dictionaries/${file}`,
      source: `desktop/resources/dictionaries/${file}`,
    })),
    // The bundled page fonts' OFL notices (#218 review).
    ...FONT_NOTICES.map(({ file }) => ({
      path: `fonts/${file}`,
      source: `${FONT_NOTICES_DIR}/${file}`,
    })),
  ];

/**
 * The resources directory of a packaged app: `TinyDocy.app` →
 * `Contents/Resources`; an executable (Windows, Linux) → `resources/`
 * beside it.
 */
export function resourcesDirOf(target: string): string {
  return target.endsWith(".app")
    ? join(target, "Contents", "Resources")
    : join(dirname(target), "resources");
}

/** Every notice that is missing or empty under `resourcesDir/licenses/`. */
export function licenseProblems(resourcesDir: string): string[] {
  const problems: string[] = [];
  for (const { path } of LICENSE_NOTICES) {
    const file = join(resourcesDir, LICENSES_DIR, path);
    if (!existsSync(file)) problems.push(`${LICENSES_DIR}/${path} is missing`);
    else if (statSync(file).size === 0)
      problems.push(`${LICENSES_DIR}/${path} is empty`);
  }
  return problems;
}
