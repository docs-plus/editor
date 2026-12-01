/**
 * W13 lands dark: every place that reaches the web Settings dialog checks
 * `NEXT_PUBLIC_WEB_SETTINGS` inline (an imported constant would not be
 * compiled out), so a few small pieces are copied rather than imported.
 * This pins each copy to its source, and pins where the dialog's `import()`
 * may appear, so a later edit can't let the dialog into a flag-off build.
 * `scripts/check-editor-chunk-size.ts` checks the build output itself.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { SETTINGS_LOAD_FAILED } from "@/lib/prefs/web-settings-panes";

const read = (path: string) => readFileSync(path, "utf8");
const squash = (code: string) => code.replace(/\s+/g, " ").trim();

const HOST_IMPORT = 'import("@/components/settings/web/settings-host")';
/** The build-time half of the gate, which drops the code when off. */
const BUILD_GATE = squash(`process.env.NEXT_PUBLIC_WEB_SETTINGS === "1" ||
  process.env.NODE_ENV !== "production"`);
/** The runtime gate, as `webSettingsOn()` writes it. */
const RUNTIME_GATE = squash(`process.env.NEXT_PUBLIC_WEB_SETTINGS === "1" ||
  (process.env.NODE_ENV !== "production" &&
    window.__TINYDOCY_WEB_SETTINGS === true)`);

/** Every file under these folders that mentions `needle`. */
function filesWith(needle: string): string[] {
  const glob = new Bun.Glob("{app,components,hooks,lib}/**/*.{ts,tsx}");
  return [...glob.scanSync(".")]
    .filter((file) => read(file).includes(needle))
    .sort();
}

describe("the web Settings dialog's gate (W13)", () => {
  it("imports the dialog only from its three entry points, each behind the build gate", () => {
    expect(filesWith(HOST_IMPORT)).toEqual([
      "components/prefs/page-popover/page-panel.tsx",
      "components/smart-toolbar/row/row-menu-bodies.tsx",
      "lib/editor-actions/prefs-actions.ts",
    ]);
    for (const file of filesWith(HOST_IMPORT)) {
      const source = squash(read(file));
      const calls: number[] = [];
      for (
        let at = source.indexOf(HOST_IMPORT);
        at !== -1;
        at = source.indexOf(HOST_IMPORT, at + 1)
      ) {
        // `typeof import(…)` is a type, erased from the build.
        if (!source.slice(at - 7, at).includes("typeof")) calls.push(at);
      }
      expect({ file, calls: calls.length }).toEqual({ file, calls: 1 });
      // The import is the true branch of the build gate's ternary.
      const gated = source.slice(calls[0] - 160, calls[0]).includes(BUILD_GATE);
      expect({ file, gated }).toEqual({ file, gated: true });
    }
  });

  it("reads the dev hook only outside production builds", () => {
    for (const file of filesWith("__TINYDOCY_WEB_SETTINGS")) {
      const source = squash(read(file));
      let at = source.indexOf("window.__TINYDOCY_WEB_SETTINGS === true");
      while (at !== -1) {
        expect({
          file,
          guarded: source
            .slice(at - 60, at)
            .includes('process.env.NODE_ENV !== "production" &&'),
        }).toEqual({ file, guarded: true });
        at = source.indexOf("window.__TINYDOCY_WEB_SETTINGS === true", at + 1);
      }
    }
  });

  it("keeps each inline copy of the runtime gate equal to webSettingsOn()", () => {
    const copies: [string, string][] = [
      ["lib/prefs/web-settings-panes.ts", "export function webSettingsOn"],
      [
        "components/smart-toolbar/row/row-menu-bodies.tsx",
        "const settingsOn =",
      ],
      ["components/prefs/page-popover/page-panel.tsx", "const webSettingsOn ="],
    ];
    for (const [file, start] of copies) {
      const source = squash(read(file));
      const at = source.indexOf(start);
      expect({ file, found: at !== -1 }).toEqual({ file, found: true });
      expect({
        file,
        same: source.slice(at, at + 400).includes(RUNTIME_GATE),
      }).toEqual({ file, same: true });
    }
  });

  it("keeps each inline copy of the load-failed line equal to SETTINGS_LOAD_FAILED", () => {
    const copies: [string, RegExp][] = [
      [
        "components/smart-toolbar/row/row-menu-bodies.tsx",
        /SETTINGS_LOAD_FAILED_TEXT =\s*"([^"]+)"/,
      ],
      [
        "components/prefs/page-popover/page-panel.tsx",
        /const SETTINGS_LOAD_FAILED =\s*"([^"]+)"/,
      ],
    ];
    for (const [file, pattern] of copies)
      expect({ file, text: read(file).match(pattern)?.[1] }).toEqual({
        file,
        text: SETTINGS_LOAD_FAILED,
      });
  });

  it("compiles the status card's identity listener out with the build gate", () => {
    const source = squash(
      read("components/tiptap-ui/user-identity-button.tsx"),
    );
    const at = source.indexOf("const IdentitySync =");
    expect(source.slice(at, at + 160)).toContain(BUILD_GATE);
  });
});
