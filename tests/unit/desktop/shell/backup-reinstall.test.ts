/**
 * The reinstall sheet (UX §5.1): another library's backups in the folder
 * are offered once; an empty library gets "Restore your documents from the
 * 12 Nov backup?" [Restore] [Start Empty], one with documents the adopt
 * variant [Restore] [Not Now]; Restore adopts what it restored and what
 * was already here, then says so in a pill, or in the partly-failed sheet.
 */
import { describe, expect, test } from "bun:test";

import type { ForeignBackups } from "@/desktop/main/backup/backups";
import {
  offerReinstallRestore,
  type ReinstallDeps,
  type ReinstallQuestion,
  reinstallQuestion,
} from "@/desktop/main/backup/reinstall";
import type { StorageCall } from "@/desktop/main/doc-handlers";

const FOUND: ForeignBackups = {
  libraries: ["lib-old"],
  at: Date.UTC(2026, 10, 12),
  files: ["/b/Q4-11111111.tinydoc", "/b/Notes-22222222.tinydoc"],
};

function harness(
  over: Partial<ReinstallDeps> & { docs?: number; answer?: boolean } = {},
) {
  const log: string[] = [];
  const asked: ReinstallQuestion[] = [];
  let declined: string[] = [];
  const call = (async (op: string) =>
    op === "sidebar"
      ? { docs: Array.from({ length: over.docs ?? 0 }, () => ({})), tags: [] }
      : { trashed: [] }) as unknown as StorageCall;
  const deps: ReinstallDeps = {
    foreignBackups: async (skip) =>
      FOUND.libraries.every((library) => skip.includes(library)) ? null : FOUND,
    adopt: (paths) => log.push(`adopt:${paths.join(",")}`),
    call,
    restore: async (paths) => ({
      restored: paths.length,
      existing: 0,
      inTrash: 0,
      failed: [],
      imagesMissing: [],
      restoredPaths: [...paths],
      presentPaths: [],
    }),
    folder: () => "~/TinyDocy Backups",
    declined: () => declined,
    decline: (libraries) => {
      declined = [...new Set([...declined, ...libraries])];
    },
    ask: async (question) => {
      asked.push(question);
      return over.answer ?? true;
    },
    partlyFailed: async (message, detail) => {
      log.push(`sheet:${message} ${detail}`);
    },
    notice: (message) => log.push(`pill:${message}`),
    day: () => "12 Nov",
    log: () => undefined,
    ...over,
  };
  return { deps, log, asked, declined: () => declined };
}

describe("reinstall sheet", () => {
  test("an empty library: §5.1's question, then the restore and its pill", async () => {
    const h = harness();
    expect(await offerReinstallRestore(h.deps)).toBe(true);
    expect(h.asked).toEqual([
      {
        message: "Restore your documents from the 12 Nov backup?",
        detail: "TinyDocy found 2 documents in ~/TinyDocy Backups.",
        restore: "Restore",
        decline: "Start Empty",
      },
    ]);
    expect(h.log).toEqual([
      `adopt:${FOUND.files.join(",")}`,
      "pill:Restored 2 documents from the 12 Nov backup.",
    ]);
    // Never offered again for that library.
    expect(h.declined()).toEqual(["lib-old"]);
  });

  test("Start Empty is remembered; the sheet doesn't come back", async () => {
    const h = harness({ answer: false });
    expect(await offerReinstallRestore(h.deps)).toBe(false);
    expect(h.declined()).toEqual(["lib-old"]);
    expect(await offerReinstallRestore(h.deps)).toBe(false);
    expect(h.asked).toHaveLength(1);
    expect(h.log).toEqual([]);
  });

  test("a library with documents is asked the adopt question", () => {
    expect(
      reinstallQuestion(FOUND, false, "~/TinyDocy Backups", () => "12 Nov"),
    ).toEqual({
      message: "Restore the documents in your backup folder?",
      detail:
        "~/TinyDocy Backups has 2 documents from another TinyDocy library (backed up 12 Nov). Restoring adds the ones this library doesn't have.",
      restore: "Restore",
      decline: "Not Now",
    });
    expect(
      reinstallQuestion(
        { ...FOUND, at: null },
        true,
        "~/TinyDocy Backups",
        () => "x",
      ).message,
    ).toBe("Restore your documents from the backup?");
  });

  test("partly failed: §5.1's sheet; already-present files are adopted too", async () => {
    const h = harness({
      docs: 1,
      restore: async () => ({
        restored: 1,
        existing: 0,
        inTrash: 0,
        failed: [{ name: "Notes-22222222.tinydoc", reason: "damaged" }],
        imagesMissing: [],
        restoredPaths: [FOUND.files[0]],
        presentPaths: ["/b/Here-33333333.tinydoc"],
      }),
    });
    await offerReinstallRestore(h.deps);
    expect(h.asked[0].decline).toBe("Not Now");
    expect(h.log).toEqual([
      `adopt:${FOUND.files[0]},/b/Here-33333333.tinydoc`,
      "sheet:1 of 2 documents were restored. 1 backup file couldn't be read. It's still in ~/TinyDocy Backups.",
    ]);
  });

  test('everything already here: says so instead of "Restored 0"', async () => {
    const h = harness({
      restore: async () => ({
        restored: 0,
        existing: 2,
        inTrash: 0,
        failed: [],
        imagesMissing: [],
        restoredPaths: [],
        presentPaths: [...FOUND.files],
      }),
    });
    await offerReinstallRestore(h.deps);
    expect(h.log.at(-1)).toBe(
      "pill:These documents are already in your library, so nothing was restored.",
    );
  });

  test("nothing to offer: no question", async () => {
    const h = harness({ foreignBackups: async () => null });
    expect(await offerReinstallRestore(h.deps)).toBe(false);
    expect(h.asked).toEqual([]);
  });
});
