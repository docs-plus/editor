/**
 * Comments on the web `/s/` view (P4.11; comments design §6.3, §10 "View
 * only") against a real share server with `HOCUS_COMMENTS=on`. Needs
 * `next dev` with `NEXT_PUBLIC_SHARES=1` and `NEXT_PUBLIC_COMMENTS=on`
 * (`SHARE_COMMENTS_E2E=1` says so; skipped otherwise).
 *
 * - An edit link comments; a view link sees the thread, read only, with
 *   the view-link copy, and sends no comment write.
 * - `SHARE_COMMENTS_SHOTS=<dir>` saves light and dark, desktop and 390 px.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

import { createShare, openShare, ownerCall } from "./helpers/share-server";

test.use({ bypassCSP: true });
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.skip(
  process.env.SHARE_COMMENTS_E2E !== "1",
  "needs next dev with NEXT_PUBLIC_SHARES=1 and NEXT_PUBLIC_COMMENTS=on",
);

let hocus: SpawnedHocus;
let httpOrigin: string;
let appOrigin: string;

test.beforeAll(async ({ baseURL }) => {
  appOrigin = new URL(baseURL ?? "http://localhost:3000").origin;
  hocus = await spawnHocus({
    HOCUS_SHARES: "on",
    HOCUS_SHARE_ORIGINS: appOrigin,
    HOCUS_COMMENTS: "on",
  });
  httpOrigin = hocus.url.replace(/^ws/, "http");
});

test.afterAll(async () => {
  await hocus.stop();
});

async function selectText(page: Page, text: string) {
  await page.evaluate((needle) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("no editor");
    let from = -1;
    editor.state.doc.descendants((node, pos) => {
      if (from === -1 && node.isText && node.text?.includes(needle))
        from = pos + (node.text?.indexOf(needle) ?? 0);
    });
    if (from === -1) throw new Error(`no text "${needle}"`);
    editor
      .chain()
      .focus()
      .setTextSelection({ from, to: from + needle.length })
      .run();
  }, text);
}

test("an edit link comments; a view link reads them and writes nothing", async ({
  browser,
}) => {
  const share = await createShare(httpOrigin, appOrigin);
  const editor = await openShare(
    browser,
    hocus.url,
    `/s/${share.id}#e=${share.e}`,
    { viewport: { width: 1680, height: 900 } },
  );
  await editor.locator(".tiptap").click();
  await editor.keyboard.press("ControlOrMeta+End");
  await editor.keyboard.press("Enter");
  await editor.keyboard.type("A shared sentence to discuss.");
  await editor
    .locator('.document-editor-wrapper[data-comments="on"]')
    .waitFor({ state: "attached", timeout: 15_000 })
    .catch(() => undefined);
  await selectText(editor, "shared sentence");
  // The selection bubble's Comment (the view has no palette).
  await editor
    .locator('[data-smart-bubble] [data-action-id="comment.add"]')
    .click();
  const field = editor.getByRole("textbox", { name: "Add a comment…" });
  await expect(field).toBeFocused();
  await field.fill("From the web");
  await editor.keyboard.press("ControlOrMeta+Enter");
  const thread = (page: Page) =>
    page.locator("[data-comment-card]").filter({ hasText: "From the web" });
  await expect(thread(editor)).toBeVisible();

  const viewer = await openShare(
    browser,
    hocus.url,
    `/s/${share.id}#v=${share.v}`,
    { viewport: { width: 1680, height: 900 } },
  );
  // Count the viewer's own writes to the comments map from here on.
  await viewer.evaluate(() => {
    const doc = (
      window.__tiptap_editor?.extensionManager.extensions.find(
        (extension) => extension.name === "collaboration",
      )?.options as { document?: import("yjs").Doc } | undefined
    )?.document;
    const w = window as Window & { __viewerWrites?: number };
    w.__viewerWrites = 0;
    doc?.getMap("comments").observe((_event, transaction) => {
      if (transaction.local) w.__viewerWrites = (w.__viewerWrites ?? 0) + 1;
    });
  });
  await expect(viewer.locator(".comment-range")).toHaveText("shared sentence", {
    timeout: 20_000,
  });
  await viewer.locator("[data-comments-count]").click();
  const panel = viewer.locator("[data-comments-panel]");
  await expect(panel).toContainText(
    "You can read this document and its comments. Ask for an edit link to comment.",
  );
  const card = panel.locator("[data-comment-card]").filter({
    hasText: "From the web",
  });
  await expect(card).toBeVisible();
  await card.getByText("From the web", { exact: true }).click();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Resolve" })).toHaveCount(0);
  expect(
    await viewer.evaluate(
      () => (window as Window & { __viewerWrites?: number }).__viewerWrites,
    ),
  ).toBe(0);

  const dir = process.env.SHARE_COMMENTS_SHOTS;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    for (const theme of ["light", "dark"] as const) {
      for (const [page, who] of [
        [editor, "edit"],
        [viewer, "view"],
      ] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.evaluate((t) => {
          document.documentElement.classList.toggle("dark", t === "dark");
        }, theme);
        for (const width of [1680, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await page.waitForTimeout(400);
          await page.screenshot({
            path: join(dir, `share-${who}-${theme}-${width}.png`),
          });
        }
        await page.setViewportSize({ width: 1680, height: 900 });
      }
    }
  }
  await editor.context().close();
  await viewer.context().close();
});

test("an edit link on a share made view-only reads comments, with its own copy", async ({
  browser,
}) => {
  const share = await createShare(httpOrigin, appOrigin);
  await ownerCall(httpOrigin, appOrigin, share, "POST", "/view-only");
  const page = await openShare(
    browser,
    hocus.url,
    `/s/${share.id}#e=${share.e}`,
    { viewport: { width: 1680, height: 900 } },
  );
  await expect(
    page.getByText("Editing was turned off for everyone"),
  ).toBeVisible({ timeout: 20_000 });
  await page
    .locator('.document-editor-wrapper[data-comments="on"]')
    .waitFor({ state: "attached", timeout: 15_000 })
    .catch(() => undefined);
  // The panel says why, without asking for the edit link they hold.
  await page.keyboard.press("Meta+Alt+Shift+KeyM");
  const panel = page.locator("[data-comments-panel]");
  await expect(panel).toContainText(
    "Editing was turned off for everyone, so comments are read-only too.",
  );
  await expect(panel).not.toContainText("Ask for an edit link");
  await page.context().close();
});
