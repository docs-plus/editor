/**
 * File › Export All…'s pill (UX §5.4): sticky while main exports, with a
 * determinate bar and Cancel, then the summary through `announce()` with
 * Show in Finder; one pill at a time.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { ExportPill } from "@/components/desktop/export-pill";
import type { WindowChrome } from "@/components/desktop/window-chrome";
import type { ExportStatus } from "@/desktop/shared/ipc-contract";
import { getNotice } from "@/lib/announce";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (!mounted) return;
  act(() => mounted?.root.unmount());
  mounted.container.remove();
  mounted = null;
});

const running = (done: number, total: number): ExportStatus => ({
  running: true,
  done,
  total,
  folder: "~/Desktop/TinyDocy Export 15 Nov",
  result: null,
});

describe("ExportPill", () => {
  it("follows the export, cancels, then says how it ended", () => {
    let emit: (status: ExportStatus) => void = () => undefined;
    const calls: string[] = [];
    const chrome = {
      onExportProgress: (listener: (status: ExportStatus) => void) => {
        emit = listener;
        return () => undefined;
      },
      cancelExport: () => calls.push("cancel"),
      showExport: () => calls.push("show"),
    } as unknown as WindowChrome;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted = { root, container };
    act(() => root.render(createElement(ExportPill, { chrome })));
    expect(container.querySelector("[data-export-pill]")).toBeNull();

    const before = getNotice();
    act(() => emit(running(0, 214)));
    // Spoken from the pill's own region, never a second pill.
    expect(getNotice()).toBe(before);
    expect(
      container.querySelector("[data-export-pill] [role=status]")?.textContent,
    ).toBe("Exporting all documents…");
    act(() => emit(running(37, 214)));
    const pill = container.querySelector("[data-export-pill]") as HTMLElement;
    expect(pill.textContent).toContain("Exporting 37 of 214…");
    const bar = pill.querySelector("progress") as HTMLProgressElement;
    expect(bar.getAttribute("aria-label")).toBe("Export all");
    expect(bar.value).toBe(37);
    act(() =>
      (
        [...pill.querySelectorAll("button")].find(
          (button) => button.textContent === "Cancel",
        ) as HTMLButtonElement
      ).click(),
    );
    expect(calls).toEqual(["cancel"]);

    act(() =>
      emit({
        ...running(214, 214),
        running: false,
        result: {
          outcome: "done",
          exported: 214,
          total: 214,
          markdownFailed: 0,
          failed: 0,
          skipped: 0,
          problem: null,
        },
      }),
    );
    expect(container.querySelector("[data-export-pill]")).toBeNull();
    const notice = getNotice();
    expect(notice?.text).toBe(
      "Exported 214 documents to ~/Desktop/TinyDocy Export 15 Nov.",
    );
    expect(notice?.done).toBe(true);
    notice?.action?.run();
    expect(calls).toEqual(["cancel", "show"]);
  });
});
