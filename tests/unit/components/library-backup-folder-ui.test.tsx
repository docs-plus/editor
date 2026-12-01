/**
 * W8: the backup folder hook under React StrictMode (effects mount,
 * clean up and mount again): every interval, idle callback and listener
 * it starts is stopped on unmount, and nothing shows where the browser
 * has no folder picker.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";

import {
  type BackupFolder,
  useBackupFolder,
} from "@/components/library-web/backup-folder-ui";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const libraries: LibraryDb[] = [];
const restore: (() => void)[] = [];

afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
  for (const library of libraries.splice(0)) library.close();
});

/** Replaces `window[name]` for this test. */
function stub(name: string, value: unknown) {
  const had = Object.hasOwn(window, name);
  const before = (window as unknown as Record<string, unknown>)[name];
  Object.defineProperty(window, name, {
    configurable: true,
    writable: true,
    value,
  });
  restore.push(() => {
    if (had)
      Object.defineProperty(window, name, {
        configurable: true,
        writable: true,
        value: before,
      });
    else Reflect.deleteProperty(window, name);
  });
}

function Probe({
  db,
  onRender,
  onChange,
}: {
  db: LibraryDb;
  onRender: (value: BackupFolder) => void;
  onChange?: () => void;
}) {
  onRender(useBackupFolder(db, onChange));
  return null;
}

async function mountHook(onChange?: () => void): Promise<{
  seen: () => BackupFolder | null;
  unmount: () => void;
}> {
  const library = await createFakeBrowser().open();
  libraries.push(library);
  let latest: BackupFolder | null = null;
  const probe = createElement(Probe, {
    db: library,
    onChange,
    onRender: (value: BackupFolder) => {
      latest = value;
    },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(StrictMode, null, probe));
  });
  return {
    seen: () => latest,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("useBackupFolder", () => {
  it("stops every timer it started, under StrictMode", async () => {
    const intervals = new Set<number>();
    const idles = new Set<number>();
    const realSetInterval = window.setInterval.bind(window);
    const realClearInterval = window.clearInterval.bind(window);
    let nextIdle = 1;
    stub("showDirectoryPicker", async () => {
      throw new DOMException("cancelled", "AbortError");
    });
    stub("setInterval", ((fn: () => void, ms?: number) => {
      const id = realSetInterval(fn, ms) as unknown as number;
      intervals.add(id);
      return id;
    }) as typeof window.setInterval);
    stub("clearInterval", ((id?: number) => {
      if (id !== undefined) intervals.delete(id);
      realClearInterval(id);
    }) as typeof window.clearInterval);
    stub("requestIdleCallback", () => {
      const id = nextIdle++;
      idles.add(id);
      return id;
    });
    stub("cancelIdleCallback", (id: number) => idles.delete(id));

    const hook = await mountHook();
    expect(hook.seen()?.supported).toBe(true);
    // StrictMode ran the effect twice: only the second set is live.
    expect(intervals.size).toBe(1);
    expect(idles.size).toBe(1);
    hook.unmount();
    expect(intervals.size).toBe(0);
    expect(idles.size).toBe(0);
  });

  it("offers nothing without a folder picker", async () => {
    stub("showDirectoryPicker", undefined);
    const hook = await mountHook();
    expect(hook.seen()?.supported).toBe(false);
    expect(hook.seen()?.status).toEqual({ kind: "none" });
    hook.unmount();
  });

  it("doesn't wake the reminder after mirrors that change nothing", async () => {
    // Idle callbacks run at once, so every start mirrors (no folder here).
    stub("showDirectoryPicker", async () => {
      throw new DOMException("cancelled", "AbortError");
    });
    stub("requestIdleCallback", (run: () => void) => setTimeout(run, 0));
    stub("cancelIdleCallback", (id: number) => clearTimeout(id));
    let woken = 0;
    const hook = await mountHook(() => woken++);
    for (let i = 0; i < 3; i++) {
      document.dispatchEvent(new Event("visibilitychange"));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(hook.seen()?.status).toEqual({ kind: "none" });
    // Typing must cause no library reads: the reminder re-reads only when
    // the folder's health changes, which it never did.
    expect(woken).toBe(0);
    hook.unmount();
  });
});
