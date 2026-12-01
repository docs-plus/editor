/**
 * The web library's backup UI (W7): the export pill's states, the
 * reminder hook against a real (fake-indexeddb) library (due, snoozed,
 * the card's copy), the reminder pill, and the first-run nudge claimed by
 * one tab.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  ExportPill,
  type Reminder,
  ReminderPill,
  useBackupReminder,
  useFirstRunNudge,
} from "@/components/library-web/backup-ui";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { createLibraryDoc } from "@/lib/platform/web/library/library-docs";
import { META_KEYS, STORES } from "@/lib/platform/web/library/library-schema";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = 24 * 60 * 60 * 1000;
const mounted: { root: Root; container: HTMLElement }[] = [];
const libraries: LibraryDb[] = [];
const realStorage = navigator.storage;

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  for (const library of libraries.splice(0)) library.close();
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    get: () => realStorage,
  });
  sessionStorage.clear();
});

function render(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  act(() => root.render(element));
  return container;
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });

/**
 * Settles until `done()` holds, at most `capMs`: the card needs a second
 * dynamic import and an IndexedDB read, more than a fixed few turns.
 */
async function settleUntil(done: () => boolean, capMs = 2_000) {
  const until = Date.now() + capMs;
  while (!done() && Date.now() < until) {
    await act(() => new Promise((r) => setTimeout(r, 10)));
  }
}

async function oldLibraryWithAChange() {
  const browser = createFakeBrowser();
  const db = await browser.open();
  libraries.push(db);
  await db.run([STORES.meta], "readwrite", null, (tx, { done }) => {
    tx.objectStore(STORES.meta).put({
      key: META_KEYS.createdAt,
      value: Date.now() - 30 * DAY,
    });
    done(undefined);
  });
  await createLibraryDoc(db, { id: "d1" }, Date.now() - DAY);
  return { db, keyRange: browser.keyRange };
}

describe("export pill", () => {
  it("shows progress as a progressbar with Cancel, then the outcome", () => {
    let cancelled = 0;
    const container = render(
      <ExportPill
        status={{ kind: "running", done: 33, total: 120 }}
        onCancel={() => (cancelled += 1)}
        onDismiss={() => {}}
      />,
    );
    const bar = container.querySelector('[role="progressbar"]') as HTMLElement;
    expect(bar.textContent).toBe("Exporting 34 of 120…");
    expect(bar.getAttribute("aria-valuemax")).toBe("120");
    act(() => (container.querySelector("button") as HTMLButtonElement).click());
    expect(cancelled).toBe(1);
  });

  it("says when the export is done or failed, and is gone when idle", () => {
    const done = render(
      <ExportPill
        status={{ kind: "done", text: "Exported 3 documents." }}
        onCancel={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(done.querySelector('[role="status"]')?.textContent).toContain(
      "Exported 3 documents.",
    );
    const failed = render(
      <ExportPill
        status={{ kind: "failed", text: "Too large." }}
        onCancel={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(failed.querySelector('[role="alert"]')?.textContent).toContain(
      "Too large.",
    );
    const idle = render(
      <ExportPill
        status={{ kind: "idle" }}
        onCancel={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(idle.innerHTML).toBe("");
  });
});

/** The hook's latest value, kept by `ReminderProbe` (a ref, never a reassigned global). */
const latest: { reminder: Reminder | null } = { reminder: null };
function ReminderProbe({ db }: { db: LibraryDb }) {
  const value = useBackupReminder(db);
  useEffect(() => {
    latest.reminder = value;
  });
  return <ReminderPill reminder={value} onOpen={() => {}} />;
}

describe("backup reminder", () => {
  it("shows the pill and the card's copy when a backup is due, and a snooze hides it", async () => {
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      get: () => ({ persisted: async () => false }),
    });
    const { db } = await oldLibraryWithAChange();
    const container = render(<ReminderProbe db={db} />);
    await settleUntil(() => Boolean(latest.reminder?.card));
    expect(container.textContent).toBe("Back up your documents");
    expect(latest.reminder?.card?.lines[0]).toBe(
      "You changed 1 document since you started.",
    );
    expect(latest.reminder?.card?.actions).toEqual([
      "export_all",
      "remind_in_a_week",
    ]);
    act(() => latest.reminder?.snooze());
    await settleUntil(() => container.textContent === "");
    expect(container.textContent).toBe("");
  });

  it("is quiet for a library with nothing changed since it began", async () => {
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      get: () => ({ persisted: async () => false }),
    });
    const browser = createFakeBrowser();
    const db = await browser.open();
    libraries.push(db);
    const container = render(<ReminderProbe db={db} />);
    await settle();
    expect(container.textContent).toBe("");
  });
});

function NudgeProbe({
  db,
  count,
  onOpen,
}: {
  db: LibraryDb;
  count: number;
  onOpen: () => void;
}) {
  useFirstRunNudge(db, count, onOpen);
  return null;
}

describe("first-run nudge", () => {
  it("opens the card once, at 3 documents, for one of two tabs", async () => {
    const browser = createFakeBrowser();
    const a = await browser.open();
    const b = await browser.open();
    libraries.push(a, b);
    let opened = 0;
    render(<NudgeProbe db={a} count={2} onOpen={() => (opened += 1)} />);
    await settle();
    expect(opened).toBe(0);
    render(<NudgeProbe db={a} count={3} onOpen={() => (opened += 1)} />);
    render(<NudgeProbe db={b} count={3} onOpen={() => (opened += 1)} />);
    await settle();
    expect(opened).toBe(1);
  });
});
