import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

type FlagModule = typeof import("@/lib/platform/web/library/library-flag");

const ROOT = path.resolve(import.meta.dir, "../../../../../..");
const original = process.env.NEXT_PUBLIC_LIBRARY;
/** The app's own code: what the web build, the desktop app and scripts run. */
const APP_DIRS = [
  "app",
  "components",
  "hooks",
  "extensions",
  "lib",
  "scripts",
  "desktop",
];

afterEach(() => {
  if (original === undefined) delete process.env.NEXT_PUBLIC_LIBRARY;
  else process.env.NEXT_PUBLIC_LIBRARY = original;
  resetModules();
});

async function flagWith(value: string | undefined): Promise<boolean> {
  if (value === undefined) delete process.env.NEXT_PUBLIC_LIBRARY;
  else process.env.NEXT_PUBLIC_LIBRARY = value;
  const { LIBRARY_ENABLED } = await importFresh<FlagModule>(
    "@/lib/platform/web/library/library-flag",
  );
  return LIBRARY_ENABLED;
}

/** Every source file under `dir`, skipping build output and dependencies. */
function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(name)) files.push(full);
  }
  return files;
}

describe("NEXT_PUBLIC_LIBRARY (web library §2.8)", () => {
  it("is off by default, so the library lands dark", async () => {
    expect(await flagWith(undefined)).toBe(false);
    expect(await flagWith("")).toBe(false);
    expect(await flagWith("0")).toBe(false);
    expect(await flagWith("true")).toBe(false);
  });

  it("turns on only with 1", async () => {
    expect(await flagWith("1")).toBe(true);
    expect(await flagWith(" 1 ")).toBe(true);
  });

  // That only the library route imports the library is checked, import by
  // import, in `tests/unit/lib/import-boundaries.test.ts` ("web library
  // stays on its route").

  it("never wipes the library: only the person's own Delete my library deletes it", () => {
    // Across the app's code, nothing but `delete-library.ts` deletes the
    // library database (other databases, such as the offline cache's, may
    // be deleted by their own modules).
    const deleter = "lib/platform/web/library/delete-library.ts";
    const libraryName = /LIBRARY_DB_NAME|["'`]tinydocy-library["'`]/;
    // Who may import the deleter: the §6.5 dialog (W6) and its tests.
    const importers = new Set(["components/library/delete-library-dialog.tsx"]);
    const reached: string[] = [];
    for (const dir of APP_DIRS) {
      const full = path.join(ROOT, dir);
      if (!existsSync(full)) continue;
      for (const file of sourceFiles(full)) {
        const rel = path.relative(ROOT, file);
        if (rel === deleter) continue;
        const text = readFileSync(file, "utf8");
        if (text.includes("deleteDatabase") && libraryName.test(text))
          reached.push(`${rel} deletes the library database`);
        if (
          /["']@\/lib\/platform\/web\/library\/delete-library["']|["']\.\/delete-library["']/.test(
            text,
          ) &&
          !importers.has(rel)
        )
          reached.push(`${rel} imports delete-library`);
      }
    }
    expect(reached).toEqual([]);
  });
});
