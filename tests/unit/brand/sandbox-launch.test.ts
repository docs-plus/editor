/**
 * The sandbox's grey icons and "TinyDocy Sandbox" name ship with the
 * library launch flag `NEXT_PUBLIC_LIBRARY` (brand design §2.3, v8), and
 * My documents keeps amber.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { BRAND_COLORS, faviconSvg, UNPLATED_PALETTES } from "@/lib/brand/mark";

import { importFresh, resetModules } from "../../helpers/import-fresh";

const saved = {
  library: process.env.NEXT_PUBLIC_LIBRARY,
  host: process.env.LIBRARY_HOST,
  target: process.env.NEXT_PUBLIC_APP_TARGET,
};

function restore(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  restore("NEXT_PUBLIC_LIBRARY", saved.library);
  restore("LIBRARY_HOST", saved.host);
  restore("NEXT_PUBLIC_APP_TARGET", saved.target);
  resetModules();
});

async function load(flag: string | undefined) {
  restore("NEXT_PUBLIC_LIBRARY", flag);
  const icons =
    await importFresh<typeof import("@/lib/pwa-icons")>("@/lib/pwa-icons");
  const { default: manifest } = await import("@/app/manifest");
  const { libraryManifest, LIBRARY_ICONS } = await import(
    "@/lib/pwa/library-manifest"
  );
  return { icons, manifest: manifest(), libraryManifest, LIBRARY_ICONS };
}

describe("the sandbox's icons and name follow NEXT_PUBLIC_LIBRARY", () => {
  test("off: amber, named TinyDocy", async () => {
    const { icons, manifest } = await load(undefined);
    expect(icons.SANDBOX_PALETTE).toBe("amber");
    expect(icons.PWA_ICONS["any-512"].palette).toBe("amber");
    expect(manifest.name).toBe("TinyDocy");
    expect(manifest.short_name).toBe("TinyDocy");
  });

  test("on: grey and named TinyDocy Sandbox, with the same frozen id", async () => {
    const { icons, manifest } = await load("1");
    expect(icons.SANDBOX_PALETTE).toBe("sandbox");
    for (const id of ["any-192", "any-512", "maskable-512"] as const)
      expect(icons.PWA_ICONS[id].palette).toBe("sandbox");
    expect(manifest.name).toBe("TinyDocy Sandbox");
    expect(manifest.short_name).toBe("Sandbox");
    expect(manifest.id).toBe("/");
    expect(manifest.icons?.map((icon) => icon.src)).toEqual([
      "/pwa-icons/any-192",
      "/pwa-icons/any-512",
      "/pwa-icons/maskable-512",
    ]);
  });

  test("never in the desktop app, whose renderer shares the root layout", async () => {
    restore("NEXT_PUBLIC_APP_TARGET", "desktop");
    const { icons, manifest } = await load("1");
    const config = await import("@/lib/site-config");
    expect(icons.SANDBOX_PALETTE).toBe("amber");
    expect(config.SANDBOX_APP_NAME).toBe("TinyDocy");
    expect(manifest.name).toBe("TinyDocy");
    expect(manifest.short_name).toBe("TinyDocy");
  });

  test("My documents stays amber either way", async () => {
    for (const flag of [undefined, "1"]) {
      const { icons, libraryManifest, LIBRARY_ICONS } = await load(flag);
      const library = libraryManifest({ ownOrigin: false });
      for (const icon of library.icons ?? []) {
        const id = icon.src.replace("/pwa-icons/", "");
        expect(icons.isPwaIconId(id)).toBe(true);
        if (icons.isPwaIconId(id))
          expect(icons.PWA_ICONS[id].palette).toBe("amber");
      }
      expect(icons.PWA_ICONS["library-apple-180"].palette).toBe("amber");
      expect(JSON.stringify(LIBRARY_ICONS)).toContain("/tab-icons/amber.svg");
      expect(JSON.stringify(LIBRARY_ICONS)).toContain("/tab-icons/amber.ico");
      expect(JSON.stringify(LIBRARY_ICONS)).not.toContain("sandbox");
    }
  });
});

describe("the sandbox favicon", () => {
  test("is the grey unplated mark, lightened on a dark tab strip", () => {
    const svg = faviconSvg("sandbox");
    expect(svg).toContain(`fill="${UNPLATED_PALETTES.sandbox.page}"`);
    expect(svg).toContain("@media (prefers-color-scheme: dark)");
    expect(svg).toContain(`fill:${BRAND_COLORS.zinc400}`);
    expect(svg).not.toContain(BRAND_COLORS.brand);
  });
});

describe("next.config.ts tab-icon rewrites", () => {
  async function rewrites(flag: string | undefined, host?: string) {
    restore("NEXT_PUBLIC_LIBRARY", flag);
    restore("LIBRARY_HOST", host);
    const { default: config } =
      await importFresh<typeof import("@/next.config")>("@/next.config");
    const rewrite = config("phase-development-server").rewrites;
    return rewrite ? await rewrite() : [];
  }

  test("none while the library is off", async () => {
    expect(await rewrites(undefined)).toEqual([]);
  });

  test("on: the root's favicon.ico and icon.svg answer grey", async () => {
    expect(await rewrites("1")).toEqual({
      beforeFiles: [
        { source: "/favicon.ico", destination: "/tab-icons/sandbox.ico" },
        { source: "/icon.svg", destination: "/tab-icons/sandbox.svg" },
      ],
      afterFiles: [],
      fallback: [],
    });
  });

  test("never on the library's own host", async () => {
    const result = await rewrites("1", "my.example.test");
    expect(Array.isArray(result)).toBe(false);
    if (Array.isArray(result)) return;
    for (const rule of result.beforeFiles ?? [])
      expect(rule.missing).toEqual([
        { type: "host", value: "my.example.test" },
      ]);
  });
});
