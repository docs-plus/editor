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
  keys: number[];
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

/** 40 keys, 80 ms apart, at the end of the document. */
export async function typing(page: Page): Promise<number[]> {
  await page.focus(EDITOR);
  await page.keyboard.press("ControlOrMeta+End");
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    (window as unknown as B0Window).__b0.keys.length = 0;
  });
  for (let i = 0; i < KEYS; i++) {
    await page.keyboard.type("a");
    await page.waitForTimeout(KEY_GAP_MS);
  }
  await page.waitForTimeout(300);
  return page.evaluate(() => (window as unknown as B0Window).__b0.keys);
}

/** Marks now as the start of the open (`t0`). */
export function markStart(page: Page): Promise<void> {
  return page.evaluate(() => {
    (window as unknown as B0Window).__b0.t0 = performance.now();
  });
}
