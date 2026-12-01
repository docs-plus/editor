/**
 * The desktop export's route allowlist and output check
 * (scripts/desktop-export.ts). The export itself is `bun run build:desktop`;
 * these cover what would fail silently: a web route or the dev bridge
 * leaking into desktop.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { resolveExportFile } from "@/desktop/shared/export-paths";
import { DEV_BRIDGE_MARKER } from "@/lib/platform/desktop/dev-bridge-wire";
import {
  checkDesktopExport,
  flattenSegmentLayout,
} from "@/scripts/desktop-export";

const REPO = join(import.meta.dir, "../../..");

let root: string;

function write(rel: string, content = rel): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "desktop-export-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("desktop routes", () => {
  // next.config.ts gives the desktop target only `*.desktop.tsx`, so these
  // files are its whole route list; a new one is a deliberate choice.
  it("are an allowlist of *.desktop.tsx files", () => {
    const files = readdirSync(join(REPO, "app"), { recursive: true })
      .map(String)
      .filter((file) => /\.desktop\.tsx?$/.test(file))
      .map((file) => file.replaceAll("\\", "/"))
      .sort();
    expect(files).toEqual([
      "about/page.desktop.tsx",
      // The consent window's page (P4.4a): name and colour before sharing.
      "consent/page.desktop.tsx",
      "error.desktop.tsx",
      "layout.desktop.tsx",
      "page.desktop.tsx",
      // The Settings window's page (P2.9b).
      "settings/page.desktop.tsx",
      // Help › What's New, the bundled release notes (P3.4).
      "whats-new/page.desktop.tsx",
    ]);
  });
});

describe("checkDesktopExport", () => {
  const PAGE = '<html><head><link rel="icon" href="/icon.svg"/></head></html>';

  function validExport(): void {
    write("out/index.html", PAGE);
    write("out/about.html", PAGE);
    write("out/about/__next.about.__PAGE__.txt", "");
    write("out/_next/static/chunks/a.js", "");
  }

  it("accepts a desktop renderer", () => {
    validExport();
    expect(checkDesktopExport(join(root, "out"))).toEqual([]);
  });

  it("requires the exact boot script in every page (the CSP hashes it)", () => {
    const boot = "(function(){})();";
    validExport();
    write("out/index.html", `${PAGE}<script>${boot}</script>`);
    expect(checkDesktopExport(join(root, "out"), { bootScript: boot })).toEqual(
      ["about.html lacks the boot script"],
    );
  });

  it("reports web-only routes", () => {
    validExport();
    write("out/privacy.html", PAGE);
    write("out/sitemap.xml", "");
    write("out/api/documents/x", "");
    expect(checkDesktopExport(join(root, "out")).sort()).toEqual([
      "web-only output: api",
      "web-only output: privacy.html",
      "web-only output: sitemap.xml",
    ]);
  });

  it("reports web metadata tags and in-app /privacy links", () => {
    validExport();
    write(
      "out/index.html",
      '<head><link rel="manifest" href="/manifest.webmanifest"/><meta property="og:image" content="x"/></head><a href="/privacy">Privacy</a>',
    );
    expect(checkDesktopExport(join(root, "out"))).toEqual([
      'index.html has <link rel="manifest"',
      'index.html has <meta property="og:image"',
      'index.html has href="\\/privacy"',
    ]);
  });

  it("reports the dev bridge in any page or chunk (architecture §11)", () => {
    validExport();
    write(
      "out/_next/static/chunks/b.js",
      `throw new Error("${DEV_BRIDGE_MARKER}: closed")`,
    );
    expect(checkDesktopExport(join(root, "out"))).toEqual([
      `${join("_next", "static", "chunks", "b.js")} has the dev bridge`,
    ]);
  });

  it("reports analytics in any page, chunk, RSC payload or stylesheet (OF1)", () => {
    validExport();
    write(
      "out/_next/static/chunks/c.js",
      'src:"https://www.googletagmanager.com/gtag/js?id="',
    );
    write("out/_next/static/chunks/d.js", 'f:"G-OFTEST1234"');
    write("out/_next/static/chunks/e.css", "url(https://analytics.google.com)");
    write("out/about.html", `${PAGE}https://region1.google-analytics.com`);
    write("out/about/__next.about.__PAGE__.txt", '"G-OFTEST1234"');
    expect(
      checkDesktopExport(join(root, "out"), {
        gaMeasurementId: "G-OFTEST1234",
      }).sort(),
    ).toEqual([
      `${join("_next", "static", "chunks", "c.js")} names googletagmanager.com`,
      `${join("_next", "static", "chunks", "d.js")} has the GA measurement ID`,
      `${join("_next", "static", "chunks", "e.css")} names analytics.google.com`,
      "about.html names google-analytics.com",
      `${join("about", "__next.about.__PAGE__.txt")} has the GA measurement ID`,
    ]);
    // An invalid or unset ID is no marker, so it can't flag random text.
    expect(
      checkDesktopExport(join(root, "out"), { gaMeasurementId: "" }),
    ).not.toContain(
      `${join("_next", "static", "chunks", "d.js")} has the GA measurement ID`,
    );
  });

  it("reports the Windows segment layout (#103)", () => {
    validExport();
    write("out/about/__next.about/__PAGE__.txt", "");
    expect(checkDesktopExport(join(root, "out"))).toEqual([
      `nested segment directory (Windows layout): ${join("about", "__next.about")}`,
    ]);
  });
});

describe("flattenSegmentLayout (#103)", () => {
  /** Every file under `out/`, relative, with `/` separators, sorted. */
  function files(dir = join(root, "out"), prefix = ""): string[] {
    return readdirSync(dir, { withFileTypes: true })
      .flatMap((entry) =>
        entry.isDirectory()
          ? files(join(dir, entry.name), `${prefix}${entry.name}/`)
          : [`${prefix}${entry.name}`],
      )
      .sort();
  }

  // The segment payloads of a macOS/Linux `bun run build:desktop`
  // (`find out -name '__next*'`), and where Next 16.4 on Windows writes
  // each one.
  const FLAT_TO_WINDOWS: Record<string, string> = {
    "__next._tree.txt": "__next._tree.txt",
    "__next.__PAGE__.txt": "__next.__PAGE__.txt",
    "about/__next._full.txt": "about/__next._full.txt",
    "about/__next.about.__PAGE__.txt": "about/__next.about/__PAGE__.txt",
    "settings/__next.settings.__PAGE__.txt":
      "settings/__next.settings/__PAGE__.txt",
    "_not-found/__next._not-found.__PAGE__.txt":
      "_not-found/__next._not-found/__PAGE__.txt",
  };

  const PAGE = '<html><head><link rel="icon" href="/icon.svg"/></head></html>';

  it("turns a Windows export into the layout macOS and Linux write", () => {
    for (const [flat, windows] of Object.entries(FLAT_TO_WINDOWS))
      write(`out/${windows}`, flat);
    write("out/about.html", PAGE);

    const fix = flattenSegmentLayout(join(root, "out"));

    expect(fix.problems).toEqual([]);
    const nested = Object.entries(FLAT_TO_WINDOWS).filter(
      ([flat, windows]) => flat !== windows,
    );
    expect(nested).toHaveLength(3);
    expect(fix.moved.sort()).toEqual(
      nested.map(([flat, windows]): [string, string] => [windows, flat]).sort(),
    );
    expect(files()).toEqual(
      [...Object.keys(FLAT_TO_WINDOWS), "about.html"].sort(),
    );
    // Each payload kept its bytes under its new name.
    for (const flat of Object.keys(FLAT_TO_WINDOWS))
      expect(readFileSync(join(root, "out", flat), "utf8")).toBe(flat);
    // The export check passes and the protocol handler's rule serves the
    // name the client asks for.
    expect(checkDesktopExport(join(root, "out"))).toEqual([]);
    const isFile = (rel: string) => existsSync(join(root, "out", rel));
    expect(
      resolveExportFile("/about/__next.about.__PAGE__.txt", isFile),
    ).toEqual({
      file: "about/__next.about.__PAGE__.txt",
      contentType: "text/plain; charset=utf-8",
    });
  });

  it("flattens deeper segment paths with a dot per level", () => {
    // A nested route as Next writes it on Windows: the page's payload under
    // out/docs/guide/, with `guide.txt` beside a `guide/` directory.
    write("out/docs/guide.html", PAGE);
    write("out/docs/guide.txt", "full");
    write("out/docs/guide/__next._tree.txt", "tree");
    write("out/docs/guide/__next.docs/guide.txt", "docs");
    write("out/docs/guide/__next.docs/guide/__PAGE__.txt", "page");
    const fix = flattenSegmentLayout(join(root, "out"));
    expect(fix.problems).toEqual([]);
    expect(files()).toEqual([
      "docs/guide.html",
      "docs/guide.txt",
      "docs/guide/__next._tree.txt",
      "docs/guide/__next.docs.guide.__PAGE__.txt",
      "docs/guide/__next.docs.guide.txt",
    ]);
    expect(
      readFileSync(
        join(root, "out/docs/guide/__next.docs.guide.__PAGE__.txt"),
        "utf8",
      ),
    ).toBe("page");
  });

  it("moves nothing in an export that is already flat", () => {
    for (const flat of Object.keys(FLAT_TO_WINDOWS)) write(`out/${flat}`);
    const before = files();
    expect(flattenSegmentLayout(join(root, "out"))).toEqual({
      moved: [],
      problems: [],
    });
    expect(files()).toEqual(before);
  });

  it("drops a nested copy that equals the flat one, and refuses one that differs", () => {
    write("out/about/__next.about.__PAGE__.txt", "same");
    write("out/about/__next.about/__PAGE__.txt", "same");
    write("out/settings/__next.settings.__PAGE__.txt", "flat");
    write("out/settings/__next.settings/__PAGE__.txt", "nested");
    const fix = flattenSegmentLayout(join(root, "out"));
    expect(fix.problems).toEqual([
      "segment payload in both layouts, differing: settings/__next.settings.__PAGE__.txt",
      "segment directory not emptied: settings/__next.settings",
    ]);
    expect(files()).toEqual([
      "about/__next.about.__PAGE__.txt",
      "settings/__next.settings.__PAGE__.txt",
      "settings/__next.settings/__PAGE__.txt",
    ]);
    expect(
      readFileSync(
        join(root, "out/settings/__next.settings.__PAGE__.txt"),
        "utf8",
      ),
    ).toBe("flat");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports a move the OS refuses as a problem line, not a throw",
    () => {
      write("out/about/__next.about/__PAGE__.txt", "payload");
      const about = join(root, "out/about");
      chmodSync(about, 0o555); // like a transient EPERM on Windows
      try {
        const fix = flattenSegmentLayout(join(root, "out"));
        expect(fix.moved).toEqual([]);
        expect(fix.problems[0]).toMatch(
          /^could not move about\/__next\.about\/__PAGE__\.txt \((EACCES|EPERM)\)$/,
        );
      } finally {
        chmodSync(about, 0o755);
      }
    },
  );

  it("never writes through a symlink at the target name", () => {
    write("secret.txt", "outside the export");
    write("out/about/__next.about/__PAGE__.txt", "payload");
    symlinkSync(
      join(root, "secret.txt"),
      join(root, "out/about/__next.about.__PAGE__.txt"),
    );
    const fix = flattenSegmentLayout(join(root, "out"));
    expect(fix.moved).toEqual([]);
    expect(fix.problems).toEqual([
      "symlink at a segment payload name: about/__next.about.__PAGE__.txt",
      "segment directory not emptied: about/__next.about",
    ]);
    expect(readFileSync(join(root, "secret.txt"), "utf8")).toBe(
      "outside the export",
    );
    expect(
      readFileSync(join(root, "out/about/__next.about/__PAGE__.txt"), "utf8"),
    ).toBe("payload");
  });

  it("never follows or moves a symlink", () => {
    write("secret.txt", "outside the export");
    mkdirSync(join(root, "out/about/__next.about"), { recursive: true });
    symlinkSync(
      join(root, "secret.txt"),
      join(root, "out/about/__next.about/__PAGE__.txt"),
    );
    const fix = flattenSegmentLayout(join(root, "out"));
    expect(fix.moved).toEqual([]);
    expect(fix.problems[0]).toBe(
      "symlink in a segment directory: about/__next.about/__PAGE__.txt",
    );
    expect(existsSync(join(root, "out/about/__next.about.__PAGE__.txt"))).toBe(
      false,
    );
  });
});
