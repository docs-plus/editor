/**
 * T22's typing ratio (offline data-model revision §5.4): typing in an open
 * document while the derive queue drains 1,000 stale documents shaped like
 * `library-10k-linked`, against the same library already derived. The
 * mark is ≤ 1.10 as in T20, with the noise floor (a second run with the
 * queue idle, S5's `chrome-control`) reported next to it.
 *
 * A measurement, not a gate: it runs only with `T22_TYPING=1` and prints
 * one JSON line (`[t22] …`): the median p95 of `T22_ROUNDS` interleaved
 * rounds (default 3) per mode, and each run. Each key is timed from the runner, as S5's
 * runner→renderer measure: `keyboard.press` resolves once the renderer
 * has handled the key. Hidden windows have no app focus, so the queue
 * would run unthrottled; the `focused` run sends `app.focusChanged` as
 * main does when a window has focus, which gives the duty cycle the
 * person typing actually gets (one document per 250 ms).
 */
import { expect, type Page, test } from "@playwright/test";

import { deriveContent } from "@/lib/headless/derive";
import {
  linkedLibrary,
  openUserLibrary,
  type StaleDoc,
  seedStale,
} from "@/tests/helpers/stale-library";

import { firstPage, type Launched, launch, newUserData } from "./helpers";

test.skip(!process.env.T22_TYPING, "T22_TYPING=1 runs the measurement");
test.setTimeout(600_000);

const DOCS = 1000;
const KEYS = 400;
const ROUNDS = Number(process.env.T22_ROUNDS ?? 3);
const EDITOR = '.tiptap[contenteditable="true"]';

type Mode = "idle" | "idle-control" | "draining-focused" | "draining";

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

/** The library, stale; `derived` drains it first, as the queue would. */
function prepare(docs: readonly StaleDoc[], derived: boolean): string {
  const userData = newUserData();
  const library = openUserLibrary(userData);
  seedStale(library, docs);
  if (derived)
    for (let job = library.nextDerive(); job; job = library.nextDerive())
      library.putDerived(job.docId, job.atSeq, deriveContent(job));
  library.shutdown();
  return userData;
}

const quantile = (sorted: number[], q: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;

async function derivedCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const t = (
      window as unknown as {
        tinydocy: {
          invoke(c: string, a: unknown): Promise<{ value?: unknown }>;
        };
      }
    ).tinydocy;
    const answer = await t.invoke("index.sidebar", {});
    const docs = (answer.value as { docs: { title: string }[] }).docs;
    return docs.filter((d) => d.title.startsWith("Document ")).length;
  });
}

async function measure(docs: readonly StaleDoc[], mode: Mode) {
  const userData = prepare(docs, mode.startsWith("idle"));
  current = await launch({ userData });
  const page = await firstPage(current.app);
  if (mode === "draining-focused")
    await current.app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send("app.focusChanged", { focused: true });
    });
  await expect(page.getByRole("navigation", { name: "Files" })).toBeVisible({
    timeout: 60_000,
  });
  // A new document to type into.
  await page.keyboard.press("ControlOrMeta+n");
  const title = page.locator(`${EDITOR} h1`).first();
  await expect(title).toHaveText("", { timeout: 30_000 });
  await title.click();
  await page.keyboard.type("Typing");
  await page.keyboard.press("Enter");
  const before = await derivedCount(page);
  const times: number[] = [];
  const text = "the quick brown fox jumps over the lazy dog ";
  for (let i = 0; i < KEYS; i += 1) {
    const started = performance.now();
    await page.keyboard.press(text[i % text.length] as string);
    times.push(performance.now() - started);
  }
  const after = await derivedCount(page);
  await current.app.close();
  current = null;
  const sorted = [...times].sort((a, b) => a - b);
  return {
    mode,
    p50: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    max: sorted.at(-1) ?? 0,
    derivedDuring: after - before,
  };
}

const median = (values: number[]) =>
  quantile(
    [...values].sort((a, b) => a - b),
    0.5,
  );

test("T22: typing while the queue drains 1,000 documents", async () => {
  const docs = linkedLibrary(DOCS);
  const modes = [
    "idle",
    "draining-focused",
    "draining",
    "idle-control",
  ] as const;
  // Interleaved rounds, so a burst of machine load hits every mode alike.
  const runs: Awaited<ReturnType<typeof measure>>[] = [];
  for (let round = 0; round < ROUNDS; round += 1)
    for (const mode of modes) runs.push(await measure(docs, mode));
  const p95 = (mode: Mode) =>
    median(runs.filter((run) => run.mode === mode).map((run) => run.p95));
  const ratio = (mode: Mode) => Number((p95(mode) / p95("idle")).toFixed(3));
  console.log(
    `[t22] ${JSON.stringify({
      platform: process.platform,
      docs: DOCS,
      keys: KEYS,
      rounds: ROUNDS,
      medianP95: Object.fromEntries(modes.map((mode) => [mode, p95(mode)])),
      ratios: {
        focused: ratio("draining-focused"),
        unthrottled: ratio("draining"),
        control: ratio("idle-control"),
      },
      runs,
    })}`,
  );
});
