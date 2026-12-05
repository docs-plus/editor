/**
 * The status chip's table (architecture §6.1): every row of the plan's
 * §5.5 "Local and sharing", "Live" and "Ended and read-only" tables, word
 * for word, from `(sync, editability, app health)`.
 */
import { describe, expect, test } from "bun:test";

import {
  type ChipInput,
  formatMegabytes,
  present,
} from "@/components/desktop/status-chip/present";
import { HEALTHY, LOCAL, type SyncState } from "@/lib/sync/doc-sync-state";

const input = (sync: SyncState, extra: Partial<ChipInput> = {}): ChipInput => ({
  sync,
  readOnly: null,
  health: HEALTHY,
  title: "Q4 plan",
  ...extra,
});

type Row = [
  state: string,
  chip: ChipInput,
  word: string,
  popover: string,
  actions: string[],
];

const ROWS: Row[] = [
  [
    "Local",
    input(LOCAL),
    "Local",
    "Only on this device and its backups. Not shared.",
    ["share"],
  ],
  [
    "Backups failing",
    input(LOCAL, {
      health: { ...HEALTHY, backupsFailing: true },
      backupFolder: "~/TinyDocy Backups",
    }),
    "Local",
    "Backups aren't being written to ~/TinyDocy Backups. Your documents are safe in the library.",
    ["open_settings"],
  ],
  [
    "Sharing",
    input({ kind: "sharing" }),
    "Sharing…",
    'Uploading "Q4 plan". The link appears when it\'s ready.',
    ["cancel"],
  ],
  [
    "Share failed",
    input({ kind: "local", shareFailed: true }),
    "Local",
    "Couldn't finish sharing. Nothing was published.",
    ["try_again"],
  ],
  [
    "Live",
    input({ kind: "live", connection: "online", attempt: 0 }),
    "Live",
    "Anyone with the link can edit. Changes sync as you type.",
    ["copy_link", "manage_sharing", "report"],
  ],
  [
    "Live, offline",
    input({ kind: "live", connection: "offline", attempt: 1 }),
    "Offline",
    "You're offline. Your changes are saved here and will sync when you reconnect.",
    [],
  ],
  [
    "Paused: too large",
    input({
      kind: "paused",
      reason: "too_large",
      attempt: 1,
      size: { bytes: 2_300_000, limit: 2_000_000 },
    }),
    "Paused",
    "Sync paused: this document is larger than the server allows (2.3 MB of 2 MB). Your changes are saved here.",
    ["make_local_copy"],
  ],
  [
    "Paused: update needed",
    input({ kind: "paused", reason: "update_needed", attempt: 1 }),
    "Paused",
    "Sync paused: this version of TinyDocy is too old for the server. Your changes are saved here.",
    ["update"],
  ],
  [
    "Paused: update needed, no verified self-update",
    input(
      { kind: "paused", reason: "update_needed", attempt: 1 },
      { selfUpdate: false },
    ),
    "Paused",
    "Sync paused: this version of TinyDocy is too old for the server. Your changes are saved here.",
    ["download_update"],
  ],
  [
    "Paused: server busy",
    input({ kind: "paused", reason: "busy", attempt: 1 }),
    "Paused",
    "Sync paused: the server is busy. We'll try again shortly.",
    ["try_now"],
  ],
  [
    // Before a join's first sync, Cancel still gives the join up (#440).
    "Paused (busy), joining",
    input({ kind: "paused", reason: "busy", attempt: 1, joining: true }),
    "Paused",
    "Sync paused: the server is busy. We'll try again shortly.",
    ["try_now", "cancel"],
  ],
  [
    "Paused: refused",
    input({ kind: "paused", reason: "refused", attempt: 1 }),
    "Paused",
    "Sync paused: the server didn't accept a change. Your changes are saved here.",
    ["make_local_copy", "copy_diagnostics"],
  ],
  [
    "Paused: comments full",
    input({ kind: "paused", reason: "comments_full", attempt: 1 }),
    "Paused",
    "This document has more comments than the server allows. Your changes are kept on this computer and aren't syncing. Delete some comments, then choose Retry.",
    ["show_comments", "retry"],
  ],
  [
    "Paused: a change refused for now, retrying",
    input({ kind: "paused", reason: "transient", attempt: 5 }),
    "Paused",
    "Sync paused: the server turned down a change for now. We'll try again shortly.",
    ["try_now"],
  ],
  [
    "Paused: a change still refused, waiting for Retry",
    input({ kind: "paused", reason: "transient", attempt: 6 }),
    "Paused",
    "Sync paused: the server keeps turning down a change. Your changes are saved here. Choose Retry to try again.",
    ["retry"],
  ],
  [
    "View-only",
    input({ kind: "view_only", forkedEdits: false }, { readOnly: "view_only" }),
    "View only",
    "You can read this live document. Ask for an edit link to make changes.",
    ["make_local_copy"],
  ],
  [
    "Made view-only with offline edits",
    input({ kind: "view_only", forkedEdits: true }, { readOnly: "view_only" }),
    "View only",
    "The sharer made this view-only. Changes you made offline are in a Local copy.",
    ["open_fork"],
  ],
  [
    "Ended: stopped",
    input({ kind: "ended", reason: "stopped" }),
    "Ended",
    "The person who shared this stopped sharing. Your copy is kept and still editable.",
    ["keep_as_local", "share_again"],
  ],
  [
    "Ended: link replaced",
    input({ kind: "ended", reason: "link_reset" }),
    "Ended",
    "This link was replaced. Ask for the new one. Your copy is kept.",
    ["keep_as_local", "open_link"],
  ],
  [
    "Ended: expired",
    input({ kind: "ended", reason: "expired" }),
    "Ended",
    "The server deleted this after 30 days without edits. Your copy is kept.",
    ["keep_as_local", "share_again"],
  ],
  [
    "Removed",
    input({ kind: "removed" }),
    "Removed",
    "The server operator removed this document. The link no longer works. Your copy is kept.",
    ["keep_as_local"],
  ],
  [
    "Too new",
    input(LOCAL, { readOnly: "doc_too_new" }),
    "Read-only",
    "This document was made with a newer TinyDocy. Update to edit it.",
    ["update"],
  ],
  [
    "Library too new",
    input(
      { kind: "live", connection: "online", attempt: 0 },
      {
        readOnly: "library_too_new",
      },
    ),
    "Read-only",
    "This library was saved by a newer TinyDocy. Update TinyDocy to edit your documents.",
    ["update"],
  ],
];

describe("plan §5.5, row by row", () => {
  test.each(ROWS)("%s", (_state, chip, word, popover, actions) => {
    const shown = present(chip);
    expect(shown.word).toBe(word);
    expect(shown.popover).toBe(popover);
    expect([...shown.actions] as string[]).toEqual(actions);
  });
});

describe("the chip's rules", () => {
  test("app health shows as the ⚠ on Local only, never over a live state", () => {
    const health = { ...HEALTHY, cantSave: true };
    expect(present(input(LOCAL, { health })).warn).toBe(true);
    expect(
      present(
        input({ kind: "live", connection: "online", attempt: 0 }, { health }),
      ).warn,
    ).toBe(false);
    expect(present(input(LOCAL)).warn).toBe(false);
  });

  test("Removed never offers Share again", () => {
    expect(present(input({ kind: "removed" })).actions).not.toContain(
      "share_again",
    );
  });

  test("every sync kind has a chip", () => {
    const states: SyncState[] = [
      LOCAL,
      { kind: "sharing" },
      { kind: "joining", connection: "connecting", attempt: 0 },
      { kind: "joining", connection: "offline", attempt: 1 },
      { kind: "live", connection: "connecting", attempt: 0 },
      {
        kind: "shares_off",
        resume: { kind: "live", connection: "online", attempt: 0 },
      },
      { kind: "ended", reason: "not_found" },
    ];
    for (const state of states) {
      const shown = present(input(state));
      expect(shown.word.length).toBeGreaterThan(0);
      expect(shown.popover.length).toBeGreaterThan(0);
    }
  });

  test("megabytes as the §5.5 example writes them", () => {
    expect(formatMegabytes(2_000_000)).toBe("2 MB");
    expect(formatMegabytes(2_300_000)).toBe("2.3 MB");
  });
});

describe("the share control's actions (#309 review)", () => {
  test("a view-only owner keeps Copy link and Manage sharing", async () => {
    const { actionsFor } = await import(
      "@/components/desktop/share/share-control"
    );
    const view = present(input({ kind: "view_only", forkedEdits: false }));
    expect(
      actionsFor({ kind: "view_only", forkedEdits: false }, true, view.actions),
    ).toEqual(["copy_link", "manage_sharing"]);
    expect(
      actionsFor(
        { kind: "view_only", forkedEdits: false },
        false,
        view.actions,
      ),
    ).toEqual([]);
  });
});
