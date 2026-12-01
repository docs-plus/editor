/**
 * The web library's Import on the import engine (IM4; onboarding §5.4
 * "e2e, web library"): a folder picked through `webkitdirectory` lands in
 * a new folder with its structure, the note's image found inside it, raw
 * HTML sanitised and links between notes counted; the same folder again
 * is skipped by hash. Real IndexedDB, Chromium and WebKit.
 *
 * The library route is W4's, so the spec bundles the harness with
 * `Bun.build` and serves it from a route: no dev server.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const ROOT = path.resolve(import.meta.dirname, "../..");
// https: Web Crypto (`crypto.subtle`) exists only in secure contexts.
const ORIGIN = "https://web-import.test";

/** A 1×1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

let bundle: Promise<string> | undefined;

async function build(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [path.join(ROOT, "tests/e2e/helpers/web-import-harness.ts")],
    target: "browser",
    format: "esm",
    define: { "process.env.NODE_ENV": '"production"' },
    banner: "globalThis.process ??= { env: {} };",
  });
  if (!result.success) throw new AggregateError(result.logs, "bundle failed");
  return result.outputs[0].text();
}

async function openHarness(page: Page): Promise<void> {
  bundle ??= build();
  const js = await bundle;
  await page.route(`${ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/")
      return route.fulfill({
        body: '<!doctype html><body><script type="module" src="/harness.js"></script>',
        contentType: "text/html",
      });
    if (pathname === "/harness.js")
      return route.fulfill({ body: js, contentType: "text/javascript" });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => typeof window.__import === "object");
}

function vault(): string {
  const base = mkdtempSync(path.join(tmpdir(), "tinydocy-im4-"));
  const dir = path.join(base, "Vault");
  mkdirSync(path.join(dir, "Notes"), { recursive: true });
  mkdirSync(path.join(dir, "attachments"));
  mkdirSync(path.join(dir, ".obsidian"));
  writeFileSync(path.join(dir, ".obsidian", "app.json"), "{}");
  writeFileSync(
    path.join(dir, "Home.md"),
    '# Home\n\nSee [[Ideas]] and ==this==.\n\n![[pic.png]]\n\n<div onclick="steal()">raw <b>bold</b><script>alert(1)</script></div>\n',
  );
  writeFileSync(path.join(dir, "Notes", "Ideas.md"), "# Ideas\n\nA thought.\n");
  writeFileSync(path.join(dir, "attachments", "pic.png"), PNG);
  return dir;
}

test("a picked folder imports through the engine; again, it is skipped", async ({
  page,
}) => {
  await openHarness(page);
  const dir = vault();
  await page.locator("#folder").setInputFiles(dir);
  const first = await page.evaluate(() => window.__import.run());
  expect(first.imported).toBe(2);
  expect(first.lines).toMatchObject({
    title: "Imported 2 of 3 files into “Vault”.",
    changed: ["1 link between notes was kept as text, like [[Ideas]]."],
  });
  const library = await page.evaluate(() => window.__import.library());
  expect(library.folders).toEqual(
    expect.arrayContaining([
      { name: "Vault", parent: null },
      { name: "Notes", parent: "Vault" },
    ]),
  );
  const home = library.docs.find((doc) => doc.title === "Home");
  expect(home?.folder).toBe("Vault");
  expect(home?.content).toContain('"highlight"');
  expect(home?.content).toContain("data:image/png;base64,");
  expect(home?.content).toContain("bold");
  expect(home?.content).not.toMatch(/alert|steal|onclick/);
  expect(library.docs.find((doc) => doc.title === "Ideas")?.folder).toBe(
    "Notes",
  );

  const again = await page.evaluate(() => window.__import.run());
  expect(again.imported).toBe(0);
  expect(again.lines).toMatchObject({
    changed: ["2 files were imported before, so they were skipped."],
  });
});
