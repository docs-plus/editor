/**
 * Spike B0's in-page measurements, shared by the Chromium and Electron
 * runners. Times are the page's own `performance.now()`, so the runner's
 * IPC with the browser adds nothing to them.
 */
import type { CDPSession, Page } from "@playwright/test";

import { MIB } from "./long-document";

export const EDITOR = '.tiptap[contenteditable="true"]';
const QUIET_MS = 1500;
const KEYS = 40;
const KEY_GAP_MS = 80;

type B0Window = {
  __b0: { t0: number; keys: number[]; tasks: [number, number][] };
};

/** Long tasks and keydown → next frame; safe to install twice. */
export function instrument(): void {
  const w = window as unknown as B0Window;
  if (w.__b0) return;
  const b0: B0Window["__b0"] = { t0: 0, keys: [], tasks: [] };
  w.__b0 = b0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      b0.tasks.push([entry.startTime, entry.duration]);
  }).observe({ type: "longtask", buffered: true });
  addEventListener(
    "keydown",
    (event) => {
      const start = event.timeStamp;
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => b0.keys.push(performance.now() - start);
        channel.port2.postMessage(0);
      });
    },
    true,
  );
}

export type Trial = {
  openMs: number;
  settleMs: number;
  longestTaskMs: number;
  heapMib: number;
  domNodes: number;
  /** Key latencies at the end of the document (body text). */
  keys: number[];
  /** Key latencies in the title (a heading: the outline changes). */
  titleKeys: number[];
};

/** Waits until every top-level block is in the editor; ms since `t0`. */
export async function waitOpen(page: Page, blocks: number): Promise<number> {
  const handle = await page.waitForFunction(
    ([selector, count]) => {
      const editor = document.querySelector(selector as string);
      return editor && editor.childElementCount >= (count as number)
        ? performance.now() - (window as unknown as B0Window).__b0.t0
        : false;
    },
    [EDITOR, blocks] as const,
    { polling: "raf", timeout: 300_000 },
  );
  return (await handle.jsonValue()) as number;
}

/** The end of the last long task after `t0`, once none ran for 1.5 s; ms since `t0`. */
export async function waitSettled(
  page: Page,
  openMs: number,
): Promise<{ settleMs: number; longestTaskMs: number }> {
  for (;;) {
    await page.waitForTimeout(QUIET_MS);
    const state = await page.evaluate(() => {
      const { t0, tasks } = (window as unknown as B0Window).__b0;
      const after = tasks.filter(([start, d]) => start + d > t0);
      return {
        end: after.reduce(
          (max, [start, d]) => Math.max(max, start + d - t0),
          0,
        ),
        longest: after.reduce((max, [, d]) => Math.max(max, d), 0),
        now: performance.now() - t0,
      };
    });
    if (state.now - state.end >= QUIET_MS)
      return {
        settleMs: Math.max(openMs, state.end),
        longestTaskMs: state.longest,
      };
  }
}

export async function heap(
  cdp: CDPSession,
): Promise<{ heapMib: number; domNodes: number }> {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("Performance.enable");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const metric = (name: string) =>
    metrics.find((m) => m.name === name)?.value ?? 0;
  return { heapMib: metric("JSHeapUsedSize") / MIB, domNodes: metric("Nodes") };
}

/** Where a typing run puts the caret: the title (the first block) or the end of the document. */
export type TypingAt = "title" | "end";

const MAC = process.platform === "darwin";
/** Chromium's document start and end keys (on macOS, ⌘↑ and ⌘↓; ⌘End does nothing there). */
const CARET_KEY: Record<TypingAt, string> = {
  title: MAC ? "Meta+ArrowUp" : "Control+Home",
  end: MAC ? "Meta+ArrowDown" : "Control+End",
};

/** The caret's top-level block, as an index among the editor's blocks (widgets left out), and the block count. */
function caretBlock(selector: string): { index: number; count: number } {
  const editor = document.querySelector(selector);
  const blocks = editor
    ? [...editor.children].filter(
        (el) => !el.classList.contains("ProseMirror-widget"),
      )
    : [];
  const anchor = getSelection()?.anchorNode ?? null;
  let el: Element | null =
    anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
  while (el && el.parentElement !== editor) el = el.parentElement;
  return { index: el ? blocks.indexOf(el) : -1, count: blocks.length };
}

/** Focuses the editor and puts the caret in the title or at the end; throws if it isn't there. */
export async function placeCaret(page: Page, at: TypingAt): Promise<void> {
  await page.focus(EDITOR);
  await page.keyboard.press(CARET_KEY[at]);
  await page.waitForTimeout(500);
  const { index, count } = await page.evaluate(caretBlock, EDITOR);
  const expected = at === "title" ? 0 : count - 1;
  if (index !== expected)
    throw new Error(
      `caret in block ${index} of ${count}, expected ${expected} (${at})`,
    );
}

/**
 * 40 keys, 80 ms apart: at the end of the document (body text) or in the
 * title. Throws unless the caret is in the expected top-level block, so a
 * key mapping that doesn't move the caret can't measure the wrong place.
 */
export async function typing(page: Page, at: TypingAt): Promise<number[]> {
  await placeCaret(page, at);
  await page.evaluate(() => {
    (window as unknown as B0Window).__b0.keys.length = 0;
  });
  for (let i = 0; i < KEYS; i++) {
    await page.keyboard.type("a");
    await page.waitForTimeout(KEY_GAP_MS);
  }
  await page.waitForTimeout(300);
  return page.evaluate(() => [...(window as unknown as B0Window).__b0.keys]);
}

/** Marks now as the start of the open (`t0`). */
export function markStart(page: Page): Promise<void> {
  return page.evaluate(() => {
    (window as unknown as B0Window).__b0.t0 = performance.now();
  });
}
