import { afterEach, describe, expect, it } from "bun:test";

import {
  addEditingTime,
  claimNudge,
  firstRunNudgeDue,
  NUDGE_EDITING_MS,
  REMINDER_INTERVALS,
  REMINDER_SNOOZE_MS,
  type ReminderInput,
  type ReminderMeta,
  readLastModifiedAt,
  readReminderMeta,
  recordFirstShare,
  recordFullExport,
  reminderInterval,
  reminderState,
  snoozeReminder,
  turnRemindersOff,
} from "@/lib/platform/web/library/backup-reminders";
import { LibraryDb } from "@/lib/platform/web/library/library-db";
import { createLibraryDoc } from "@/lib/platform/web/library/library-docs";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";

const DAY = 24 * 60 * 60 * 1000;
const CREATED = Date.UTC(2026, 10, 1);

function meta(over: Partial<ReminderMeta> = {}): ReminderMeta {
  return {
    libraryCreatedAt: CREATED,
    lastFullExportAt: null,
    snoozedUntil: null,
    off: false,
    nudgedAt: null,
    editingMs: 0,
    firstSharedAt: null,
    ...over,
  };
}

function input(over: Partial<ReminderInput> = {}): ReminderInput {
  return {
    now: CREATED + 30 * DAY,
    meta: meta(),
    lastModifiedAt: CREATED + DAY,
    engine: "chromium",
    standalone: false,
    persisted: false,
    folderHealthy: false,
    ...over,
  };
}

describe("reminder interval (§6.2 table)", () => {
  it("is none with a healthy folder, 3 days on Safari, 14 persisted, else 7", () => {
    expect(
      reminderInterval({
        standalone: false,
        engine: "chromium",
        persisted: true,
        folderHealthy: true,
      }),
    ).toBeNull();
    expect(
      reminderInterval({
        standalone: false,
        engine: "webkit",
        persisted: true,
        folderHealthy: false,
      }),
    ).toBe(REMINDER_INTERVALS.safari);
    expect(
      reminderInterval({
        standalone: false,
        engine: "webkit",
        persisted: false,
        folderHealthy: false,
      }),
    ).toBe(3 * DAY);
    expect(
      reminderInterval({
        standalone: false,
        engine: "chromium",
        persisted: true,
        folderHealthy: false,
      }),
    ).toBe(14 * DAY);
    expect(
      reminderInterval({
        standalone: false,
        engine: "firefox",
        persisted: false,
        folderHealthy: false,
      }),
    ).toBe(7 * DAY);
    expect(
      reminderInterval({
        standalone: false,
        engine: "unknown",
        persisted: null,
        folderHealthy: false,
      }),
    ).toBe(7 * DAY);
  });
});

describe("reminderState", () => {
  it("shows once the interval passed since creation, with a change", () => {
    expect(reminderState(input({ now: CREATED + 7 * DAY - 1 })).show).toBe(
      false,
    );
    const due = reminderState(input({ now: CREATED + 7 * DAY }));
    expect(due).toEqual({
      show: true,
      intervalMs: 7 * DAY,
      dueAt: CREATED + 7 * DAY,
      offerDontRemind: false,
    });
  });

  it("counts from the last full export, and needs a change since it", () => {
    const exported = CREATED + 10 * DAY;
    const base = { meta: meta({ lastFullExportAt: exported }) };
    expect(
      reminderState(
        input({ ...base, lastModifiedAt: exported, now: exported + 30 * DAY }),
      ).show,
    ).toBe(false);
    expect(
      reminderState(
        input({
          ...base,
          lastModifiedAt: exported + 1,
          now: exported + 7 * DAY - 1,
        }),
      ).show,
    ).toBe(false);
    expect(
      reminderState(
        input({
          ...base,
          lastModifiedAt: exported + 1,
          now: exported + 7 * DAY,
        }),
      ).show,
    ).toBe(true);
  });

  it("an empty library is never reminded", () => {
    expect(reminderState(input({ lastModifiedAt: null })).show).toBe(false);
  });

  it("a snooze holds it until the snooze ends", () => {
    const now = CREATED + 30 * DAY;
    const snoozed = meta({ snoozedUntil: now + REMINDER_SNOOZE_MS });
    expect(reminderState(input({ now, meta: snoozed })).show).toBe(false);
    expect(
      reminderState(input({ now: now + REMINDER_SNOOZE_MS, meta: snoozed }))
        .show,
    ).toBe(true);
  });

  it("offers Don't remind me again only when persisted or a folder is connected, and honours it only then", () => {
    expect(reminderState(input({ persisted: false })).offerDontRemind).toBe(
      false,
    );
    expect(
      reminderState(input({ persisted: true, now: CREATED + 14 * DAY }))
        .offerDontRemind,
    ).toBe(true);
    const off = meta({ off: true });
    expect(
      reminderState(
        input({ meta: off, persisted: true, now: CREATED + 30 * DAY }),
      ).show,
    ).toBe(false);
    // Persistence lost: the choice no longer applies, and reminders return.
    expect(reminderState(input({ meta: off, persisted: false })).show).toBe(
      true,
    );
  });

  it("a Safari tab never offers or honours Don't remind me again, even when persisted", () => {
    const safari = { engine: "webkit" as const, persisted: true };
    expect(
      reminderState(input({ ...safari, now: CREATED + 3 * DAY }))
        .offerDontRemind,
    ).toBe(false);
    const off = meta({ off: true });
    expect(
      reminderState(input({ ...safari, meta: off, now: CREATED + 3 * DAY }))
        .show,
    ).toBe(true);
  });

  it("the installed Safari app is exempt from the cap and follows persistence", () => {
    const app = {
      engine: "webkit" as const,
      standalone: true,
      persisted: true,
    };
    expect(reminderInterval({ ...app, folderHealthy: false })).toBe(14 * DAY);
    expect(
      reminderState(input({ ...app, now: CREATED + 14 * DAY })).offerDontRemind,
    ).toBe(true);
    expect(
      reminderState(
        input({ ...app, meta: meta({ off: true }), now: CREATED + 30 * DAY }),
      ).show,
    ).toBe(false);
  });

  it("a clock that ran ahead never freezes reminders", () => {
    const now = CREATED + 30 * DAY;
    // An export "a year from now" counts as no export.
    const future = meta({ lastFullExportAt: now + 365 * DAY });
    expect(
      reminderState(input({ now, meta: future, lastModifiedAt: CREATED + DAY }))
        .show,
    ).toBe(true);
    // A snooze longer than a snooze can be is ignored.
    const stuck = meta({ snoozedUntil: now + 365 * DAY });
    expect(reminderState(input({ now, meta: stuck })).show).toBe(true);
    // A real snooze still holds.
    expect(
      reminderState(
        input({ now, meta: meta({ snoozedUntil: now + REMINDER_SNOOZE_MS }) }),
      ).show,
    ).toBe(false);
    // A library "created" in the future has no known age: due at once.
    const created = meta({ libraryCreatedAt: now + 365 * DAY });
    expect(
      reminderState(input({ now, meta: created, lastModifiedAt: now })).show,
    ).toBe(true);
  });

  it("Safari reminds every 3 days even when persisted", () => {
    expect(
      reminderState(
        input({ engine: "webkit", persisted: true, now: CREATED + 3 * DAY }),
      ).show,
    ).toBe(true);
  });

  it("a healthy folder turns reminders off", () => {
    expect(reminderState(input({ folderHealthy: true }))).toMatchObject({
      show: false,
      intervalMs: null,
      offerDontRemind: true,
    });
  });
});

describe("the first share (W10, §8.2)", () => {
  const SHARED = CREATED + 2 * DAY;
  const at = (now: number, over: Partial<ReminderMeta> = {}) =>
    reminderState(
      input({
        now,
        lastModifiedAt: SHARED,
        meta: meta({ firstSharedAt: SHARED, ...over }),
      }),
    );

  it("makes the reminder due at once, long before the interval", () => {
    expect(at(SHARED)).toMatchObject({ show: true, dueAt: SHARED });
    // Without the share it waits for the 7-day interval.
    expect(
      reminderState(input({ now: SHARED, lastModifiedAt: SHARED })).show,
    ).toBe(false);
  });

  it("is over once an export follows the share", () => {
    expect(at(SHARED + DAY, { lastFullExportAt: SHARED + DAY / 2 }).show).toBe(
      false,
    );
  });

  it("a snooze chosen before the share doesn't hide it; one after does", () => {
    const before = SHARED - DAY;
    expect(at(SHARED, { snoozedUntil: before + REMINDER_SNOOZE_MS }).show).toBe(
      true,
    );
    const after = SHARED + 1000;
    expect(
      at(after + DAY, { snoozedUntil: after + REMINDER_SNOOZE_MS }),
    ).toMatchObject({ show: false, dueAt: after + REMINDER_SNOOZE_MS });
  });

  it("a healthy folder or Don't remind me again still win", () => {
    expect(
      reminderState(
        input({
          now: SHARED,
          lastModifiedAt: SHARED,
          folderHealthy: true,
          meta: meta({ firstSharedAt: SHARED }),
        }),
      ).show,
    ).toBe(false);
    expect(
      reminderState(
        input({
          now: SHARED,
          lastModifiedAt: SHARED,
          persisted: true,
          meta: meta({ firstSharedAt: SHARED, off: true }),
        }),
      ).show,
    ).toBe(false);
  });

  it("a share time from a clock that ran ahead is ignored", () => {
    expect(at(SHARED - DAY).show).toBe(false);
  });
});

describe("first-run nudge", () => {
  it("opens once, at 3 documents or 30 minutes of editing", () => {
    expect(firstRunNudgeDue({ meta: meta(), documentCount: 2 })).toBe(false);
    expect(firstRunNudgeDue({ meta: meta(), documentCount: 3 })).toBe(true);
    expect(
      firstRunNudgeDue({
        meta: meta({ editingMs: NUDGE_EDITING_MS }),
        documentCount: 0,
      }),
    ).toBe(true);
    expect(
      firstRunNudgeDue({ meta: meta({ nudgedAt: 1 }), documentCount: 10 }),
    ).toBe(false);
  });
});

describe("reminder state in meta", () => {
  const libraries: LibraryDb[] = [];
  afterEach(() => {
    for (const library of libraries.splice(0)) library.close();
  });

  async function open() {
    const browser = createFakeBrowser();
    const a = await browser.open({ now: () => CREATED });
    const b = await browser.open();
    libraries.push(a, b);
    return { a, b };
  }

  it("reads defaults from a new library", async () => {
    const { a } = await open();
    expect(await readReminderMeta(a)).toEqual(meta());
    expect(await readLastModifiedAt(a)).toBeNull();
  });

  it("writes snooze, off, nudge and export, and every tab reads them", async () => {
    const { a, b } = await open();
    await snoozeReminder(a, CREATED + DAY);
    await turnRemindersOff(a);
    expect(await claimNudge(a, CREATED + 2 * DAY)).toBe(true);
    expect(await readReminderMeta(b)).toMatchObject({
      snoozedUntil: CREATED + DAY + REMINDER_SNOOZE_MS,
      off: true,
      nudgedAt: CREATED + 2 * DAY,
    });
    await recordFullExport(b, CREATED + 3 * DAY);
    expect(await readReminderMeta(a)).toMatchObject({
      lastFullExportAt: CREATED + 3 * DAY,
      snoozedUntil: null,
    });
  });

  it("only one of two tabs claims the first-run nudge", async () => {
    const { a, b } = await open();
    const claims = await Promise.all([claimNudge(a, 5), claimNudge(b, 6)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await claimNudge(a, 7)).toBe(false);
  });

  it("records the first share once, whichever tab shares later", async () => {
    const { a, b } = await open();
    expect(await recordFirstShare(a, CREATED + DAY)).toBe(true);
    expect(await recordFirstShare(b, CREATED + 2 * DAY)).toBe(false);
    expect((await readReminderMeta(b)).firstSharedAt).toBe(CREATED + DAY);
  });

  it("records the export's start time", async () => {
    const { a } = await open();
    await recordFullExport(a, CREATED + DAY);
    expect((await readReminderMeta(a)).lastFullExportAt).toBe(CREATED + DAY);
  });

  it("editing time from two tabs adds up", async () => {
    const { a, b } = await open();
    await Promise.all([
      addEditingTime(a, 1000),
      addEditingTime(b, 2000),
      addEditingTime(a, 0),
    ]);
    expect((await readReminderMeta(a)).editingMs).toBe(3000);
  });

  it("reads the newest modified_at", async () => {
    const { a } = await open();
    await createLibraryDoc(a, { id: "d1" }, CREATED + DAY);
    await createLibraryDoc(a, { id: "d2" }, CREATED + 5 * DAY);
    expect(await readLastModifiedAt(a)).toBe(CREATED + 5 * DAY);
  });

  it("a read-only library refuses writes", async () => {
    const { a } = await open();
    const tooNew = new LibraryDb(
      a.db,
      true,
      createFakeBrowser().keyRange,
      () => {},
    );
    await expect(snoozeReminder(tooNew, 1)).rejects.toMatchObject({
      code: "library_too_new",
    });
    await expect(addEditingTime(tooNew, 5)).rejects.toMatchObject({
      code: "library_too_new",
    });
  });
});
