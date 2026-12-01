/**
 * `BrowserShell` (web library §7.2, W4): flushes on hide, `pagehide`,
 * `blur` and Ctrl/⌘S, and arms `beforeunload` only while edits are
 * unsaved.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { BrowserShell } from "@/lib/platform/web/library/browser-shell";

let shell: BrowserShell | null = null;
afterEach(() => {
  shell?.dispose();
  shell = null;
});

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("BrowserShell", () => {
  it("flushes when the page hides, on pagehide and blur, and on Ctrl/⌘S", async () => {
    let flushes = 0;
    shell = new BrowserShell({
      flush: () => {
        flushes++;
      },
      hasUnsaved: () => false,
    });
    setVisibility("hidden");
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("blur"));
    const save = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      cancelable: true,
    });
    window.dispatchEvent(save);
    await Promise.resolve();
    await Promise.resolve();
    expect(flushes).toBe(4);
    expect(save.defaultPrevented).toBe(true);
    setVisibility("visible");
  });

  it("asks before leaving only while edits are unsaved", () => {
    let unsaved = false;
    shell = new BrowserShell({ flush: () => {}, hasUnsaved: () => unsaved });
    const calm = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(calm);
    expect(calm.defaultPrevented).toBe(false);
    unsaved = true;
    const guarded = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(guarded);
    expect(guarded.defaultPrevented).toBe(true);
  });

  it("stops listening once disposed", () => {
    let flushes = 0;
    const local = new BrowserShell({
      flush: () => {
        flushes++;
      },
      hasUnsaved: () => true,
    });
    local.dispose();
    window.dispatchEvent(new Event("pagehide"));
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(flushes).toBe(0);
    expect(leave.defaultPrevented).toBe(false);
  });
});
