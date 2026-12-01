/**
 * App health `backups_failing` in a document window (plan §5.5, UX §5.1):
 * the footer ⚠ appears only while main says backups fail, follows main's
 * changes, its popover has the detail and Open Settings (Storage), and
 * the once-a-day pill shows when main picks this window.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  BACKUPS_PILL,
  BackupsHealth,
  backupsHealthLines,
  useBackupsPill,
} from "@/components/desktop/backups-health";
import type { WindowChrome } from "@/components/desktop/window-chrome";
import type { BackupHealth } from "@/desktop/shared/ipc-contract";
import { getNotice } from "@/lib/announce";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const FAILING: BackupHealth = {
  folder: "~/TinyDocy Backups",
  lastBackup: new Date(2026, 10, 14, 9, 12).getTime(),
  problem: "permission",
};

function fakeChrome() {
  let health: ((value: BackupHealth | null) => void) | null = null;
  let pill: (() => void) | null = null;
  const opened: Array<string | undefined> = [];
  const chrome = {
    platform: "darwin",
    onMenuIntent: () => () => undefined,
    onFullScreen: () => () => undefined,
    reportMenuState: () => undefined,
    openSettings: (pane?: string) => opened.push(pane),
    popupMenu: () => undefined,
    onBackupHealth: (listener: (value: BackupHealth | null) => void) => {
      health = listener;
      return () => {
        health = null;
      };
    },
    onBackupsPill: (listener: () => void) => {
      pill = listener;
      return () => {
        pill = null;
      };
    },
  } as unknown as WindowChrome;
  return {
    chrome,
    opened,
    setHealth: (value: BackupHealth | null) => health?.(value),
    pill: () => pill?.(),
  };
}

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (!mounted) return;
  act(() => mounted?.root.unmount());
  mounted.container.remove();
  mounted = null;
});

function render(node: ReturnType<typeof createElement>) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  act(() => root.render(node));
  return container;
}

function PillHost({ chrome }: { chrome: WindowChrome }) {
  useBackupsPill(chrome);
  return null;
}

describe("BackupsHealth", () => {
  it("shows the ⚠ only while backups fail, and follows main", () => {
    const fake = fakeChrome();
    const container = render(
      createElement(BackupsHealth, { chrome: fake.chrome }),
    );
    expect(container.querySelector("[data-testid=backups-health]")).toBeNull();
    act(() => fake.setHealth(FAILING));
    const trigger = container.querySelector(
      "[data-testid=backups-health]",
    ) as HTMLButtonElement;
    expect(trigger.getAttribute("aria-label")).toBe(
      "Backups aren't being written",
    );
    act(() => fake.setHealth(null));
    expect(container.querySelector("[data-testid=backups-health]")).toBeNull();
  });

  it("its popover says where, when and why, and opens Storage", async () => {
    const fake = fakeChrome();
    const container = render(
      createElement(BackupsHealth, { chrome: fake.chrome }),
    );
    act(() => fake.setHealth(FAILING));
    await act(async () => {
      (
        container.querySelector(
          "[data-testid=backups-health]",
        ) as HTMLButtonElement
      ).click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const popover = document.querySelector(
      "[data-testid=backups-health-popover]",
    ) as HTMLElement;
    expect(popover.textContent).toContain(
      "Backups aren't being written to ~/TinyDocy Backups. Your documents are safe in the library.",
    );
    expect(popover.textContent).toContain(
      "Reason: TinyDocy isn't allowed to write to this folder.",
    );
    const open = [...popover.querySelectorAll("button")].find(
      (button) => button.textContent === "Open Settings",
    ) as HTMLButtonElement;
    act(() => open.click());
    expect(fake.opened).toEqual(["storage"]);
  });

  it("the pill shows when main picks this window, with Open Settings", () => {
    const fake = fakeChrome();
    render(createElement(PillHost, { chrome: fake.chrome }));
    act(() => fake.pill());
    const notice = getNotice();
    expect(notice?.text).toBe(BACKUPS_PILL);
    notice?.action?.run();
    expect(fake.opened).toEqual(["storage"]);
  });

  it("copy (UX §5.1)", () => {
    const now = new Date(2026, 10, 30, 12);
    const lines = backupsHealthLines(FAILING, now);
    expect(lines[0]).toBe(
      "Backups aren't being written to ~/TinyDocy Backups. Your documents are safe in the library.",
    );
    expect(lines[1]).toMatch(/^Last backup: .*14.*, 0?9[:.]12/);
    expect(
      backupsHealthLines({ ...FAILING, lastBackup: null }, now),
    ).toHaveLength(2);
  });
});
