/**
 * The editor-chunk fence measures the sandbox's editor group (D23). Since
 * the `/s/` view loads the editor from a second lazy root (P4.3), the
 * check reads the home route's entry chunks from its client reference
 * manifest, and fails closed when it can't tell which group to measure.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  EDITOR_CHUNK_BUDGET_BYTES,
  EDITOR_CHUNK_LEDGER_BYTES,
  EDITOR_CHUNK_MAIN_GROWTH_BYTES,
  EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES,
  editorChunkBudget,
  homeEntryChunks,
  measureEditorChunk,
  WEB_SETTINGS_ONLY_STRINGS,
  webSettingsLeaks,
  webSettingsMismatch,
} from "@/scripts/check-editor-chunk-size";

const MARKER = "Main content area, start typing to enter text.";
let dir: string;

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const loader = (files: string[]) =>
  `x.v(t=>Promise.all([${files.map((f) => `"static/chunks/${f}"`).join(",")}].map(t=>s.l(t))))`;

/** A fake `.next` with the given chunks and home entry list. */
function build(
  chunks: Record<string, string>,
  homeEntry: string[] | null,
  { manifest = true }: { manifest?: boolean } = {},
) {
  dir = mkdtempSync(join(tmpdir(), "chunk-check-"));
  mkdirSync(join(dir, "static", "chunks"), { recursive: true });
  for (const [name, source] of Object.entries(chunks))
    writeFileSync(join(dir, "static", "chunks", name), source);
  if (!manifest) return dir;
  mkdirSync(join(dir, "server", "app"), { recursive: true });
  const entry = (files: string[]) =>
    `[${files.map((f) => `"static/chunks/${f}"`).join(",")}]`;
  const js =
    homeEntry === null
      ? `{"[project]/app/layout":${entry(["layout.js"])}}`
      : `{"[project]/app/page":${entry(homeEntry)}}`;
  writeFileSync(
    join(dir, "server", "app", "page_client-reference-manifest.js"),
    // The CSS list comes first and also names the page: it must be skipped.
    `globalThis.m={"entryCSSFiles":{"[project]/app/page":[{"path":"static/chunks/a.css"}]},"entryJSFiles":${js}}`,
  );
  return dir;
}

const EDITOR = { "editor.js": `/*${MARKER}*/`, "big.js": "x".repeat(4000) };

describe("measureEditorChunk", () => {
  it("measures the home page's loader, never another route's", () => {
    const next = build(
      {
        ...EDITOR,
        // The sandbox's loader, in a home entry chunk…
        "home-loader.js": loader(["editor.js", "big.js"]),
        // …and the /s/ view's own, listed later and smaller.
        "share-loader.js": loader(["editor.js"]),
      },
      ["home-loader.js"],
    );
    expect(measureEditorChunk(next).files).toEqual([
      "static/chunks/editor.js",
      "static/chunks/big.js",
    ]);
  });

  it("fails closed without the manifest", () => {
    const next = build(
      { ...EDITOR, "home-loader.js": loader(["editor.js"]) },
      [],
      { manifest: false },
    );
    expect(() => measureEditorChunk(next)).toThrow(
      "No client reference manifest",
    );
  });

  it("fails closed when the manifest has no home entry", () => {
    const next = build(EDITOR, null);
    expect(() => homeEntryChunks(next)).toThrow("No home page entry chunks");
  });

  it("fails closed when no home loader lists the editor chunk", () => {
    const next = build(
      { ...EDITOR, "share-loader.js": loader(["editor.js", "big.js"]) },
      ["other.js"],
    );
    expect(() => measureEditorChunk(next)).toThrow(
      "No loader in the home page's entry chunks",
    );
  });

  it("fails closed when two home loaders disagree", () => {
    const next = build(
      {
        ...EDITOR,
        "a.js": loader(["editor.js"]),
        "b.js": loader(["editor.js", "big.js"]),
      },
      ["a.js", "b.js"],
    );
    expect(() => measureEditorChunk(next)).toThrow("different loaders");
  });
});

describe("the web Settings dialog stays dark (W13)", () => {
  it("finds a dialog-only string in any static file, and nothing else", () => {
    build(
      {
        "a.js": "console.log('editor')",
        "b.js": `x.setAttribute("${WEB_SETTINGS_ONLY_STRINGS[0]}","")`,
      },
      null,
      { manifest: false },
    );
    mkdirSync(join(dir, "static", "css"), { recursive: true });
    writeFileSync(join(dir, "static", "css", "c.css"), ".wst-dialog{}");
    expect(webSettingsLeaks(dir).sort()).toEqual([
      `chunks/b.js: "${WEB_SETTINGS_ONLY_STRINGS[0]}"`,
      'css/c.css: "wst-dialog"',
    ]);
  });
});

describe("the build matches its flags' web Settings switch (#475)", () => {
  const leak = ['chunks/b.js: "wst-dialog"'];
  it("passes a dark build with the flag off and a dialog build with it on", () => {
    expect(webSettingsMismatch(false, [])).toBeNull();
    expect(webSettingsMismatch(true, leak)).toBeNull();
  });
  it("fails dialog code in a flag-off build", () => {
    expect(webSettingsMismatch(false, leak)).toContain(
      "NEXT_PUBLIC_WEB_SETTINGS off",
    );
  });
  it("fails a default build checked with production's flags", () => {
    expect(webSettingsMismatch(true, [])).toContain("wasn't built with them");
  });
});

// CI measures the default build and production's (#475): the ledger counts
// the build production ships, and the default build's fence is that less
// what production's flags add, so neither has slack the other spent.
describe("the two builds' fences", () => {
  it("fences the production-flags build at main plus the ledger", () => {
    expect(editorChunkBudget(true)).toBe(EDITOR_CHUNK_BUDGET_BYTES);
    expect(EDITOR_CHUNK_BUDGET_BYTES).toBe(
      EDITOR_CHUNK_MAIN_GROWTH_BYTES + EDITOR_CHUNK_LEDGER_BYTES,
    );
  });

  it("fences the default build at that less production's flag bytes", () => {
    expect(EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES).toBeGreaterThan(0);
    expect(editorChunkBudget(false)).toBe(
      EDITOR_CHUNK_BUDGET_BYTES - EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES,
    );
    expect(editorChunkBudget(false)).toBeLessThan(editorChunkBudget(true));
  });
});
