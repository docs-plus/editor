/**
 * #106 regression: after typing into a 500-heading document, Playwright's
 * `electronApp.close()` (which calls `app.quit()` in main) must end the
 * process within the quit budget. Spike S5 saw Electron never exit there on
 * macOS and Linux, and on every launch on Windows, with the renderer still
 * under a 4× CDP CPU throttle and the web app's vetoing `beforeunload`
 * armed; this spec keeps those conditions. Without the quit coordinator and
 * the ignored unload veto (`session-hardening.ts`) it hangs.
 *
 * The document is pasted (the export exposes no editor handle), so it goes
 * through the same transaction, Yjs and storage path as a user's paste.
 * Timings go to `test-results-electron/quit-timings-large-<os>.json`, which
 * desktop-shell.yml adds to the job summary.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { generateLargeDocument } from "../helpers/document-generators";
import { docToHtml } from "./doc-html";
import {
  firstPage,
  type Launched,
  launch,
  parseEvents,
  ROOT,
  startHocus,
} from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");
const HEADINGS = 500;
/** The quit coordinator's watchdog (`WATCHDOG_MS`): 3 s flush + 2 s shutdown + 1 s. */
const QUIT_BUDGET_MS = 6000;
const QUIT_MARKS = [
  "quit_start",
  "flush_done",
  "flush_timeout",
  "storage_closed",
  "exit",
  "watchdog_exit",
];

let hocus: Awaited<ReturnType<typeof startHocus>> | null = null;
let current: Launched | null = null;

test.beforeAll(async () => {
  hocus = await startHocus(
    join(mkdtempSync(join(tmpdir(), "tinydocy-hocus-")), "db.sqlite"),
  );
});
test.afterAll(async () => {
  hocus?.kill();
  await hocus?.exited;
});
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  launched.app.process().kill("SIGKILL");
  await launched.exited;
});

test(`#106: close() after typing into a ${HEADINGS}-heading document exits within budget`, async () => {
  test.setTimeout(240_000);
  current = await launch();
  const { app, stdout, exited } = current;
  const page = await firstPage(app);
  const editor = page.locator(EDITOR).first();
  await editor.waitFor({ timeout: 60_000 });

  // Paste the body after the title: a flat document of HEADINGS headings
  // with rich sections, as S5's trials.
  const [, ...body] = generateLargeDocument(HEADINGS, {
    shape: "flat",
  }).content;
  const html = docToHtml(body);
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.evaluate(
    ([selector, markup]) => {
      const target = document.querySelector(selector) as HTMLElement;
      const data = new DataTransfer();
      data.setData("text/html", markup);
      data.setData("text/plain", "");
      target.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    [EDITOR, html] as const,
  );
  await expect
    .poll(() => page.locator(`${EDITOR} > h2`).count(), { timeout: 60_000 })
    .toBeGreaterThanOrEqual(HEADINGS - 1);

  // S5's conditions: the web app's unsynced-edits guard (a vetoing
  // `beforeunload`; the desktop root arms none, but main must quit anyway)
  // and the renderer under a 4× CPU throttle that stays on through the quit.
  await page.evaluate(() => {
    window.addEventListener("beforeunload", (event) => {
      event.preventDefault();
      event.returnValue = "";
    });
  });
  const cdp = await app.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  // The caret is at the end of the paste.
  await page.keyboard.type("a".repeat(120), { delay: 10 });

  const started = Date.now();
  const closing = app.close().then(
    () => "closed" as const,
    (error: Error) => `close failed: ${error.message}`,
  );
  const code = await Promise.race([
    exited,
    new Promise<"hung">((resolve) =>
      setTimeout(() => resolve("hung"), QUIT_BUDGET_MS + 9000),
    ),
  ]);
  const wallMs = Date.now() - started;
  const closed = await Promise.race([
    closing,
    new Promise<"pending">((resolve) =>
      setTimeout(() => resolve("pending"), 5000),
    ),
  ]);
  const marks = parseEvents(stdout).filter((e) =>
    QUIT_MARKS.includes(String(e.event)),
  );

  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(
    join(RESULTS, `quit-timings-large-${process.platform}.json`),
    `${JSON.stringify({ platform: process.platform, headings: HEADINGS, htmlBytes: html.length, wallMs, code, closed, marks }, null, 2)}\n`,
  );
  console.log(
    `[quit-large] ${process.platform} wall ${wallMs} ms, close ${closed}`,
    JSON.stringify(marks),
  );

  expect(code).toBe(0);
  expect(closed).toBe("closed");
  expect(wallMs).toBeLessThan(QUIT_BUDGET_MS);
  expect(marks.map((m) => m.event)).toEqual([
    "quit_start",
    "flush_done",
    "storage_closed",
    "exit",
  ]);
  expect(marks.find((m) => m.event === "storage_closed")?.outcome).toBe(
    "clean",
  );
  // #430: spawned before every exit (its spawn time is in the timings).
  expect(marks.find((m) => m.event === "exit")?.watcher).toBe("spawned");
});
