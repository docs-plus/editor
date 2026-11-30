/**
 * Storage honesty for the web library (web library §9, W6): which state
 * the main area, the storage card and the banners show, with the exact
 * copy, decided from plain inputs so the UI (W5/W6 components) only
 * renders. The browser facts come from `storage-health.ts` (engine,
 * `persisted()`, `estimate()`) and `eviction.ts` (the marker); the
 * reminder facts from `backup-reminders.ts`.
 *
 * The copy promises no more than the browser gave: "your browser has
 * agreed", never "saved forever" (§3.2).
 */

import { libraryWasCleared } from "./eviction";
import type { LibraryDb } from "./library-db";
import { STORES } from "./library-schema";
import type { BrowserEngine } from "./storage-health";

// ---------------------------------------------------------------------------
// Main area

export type MainAreaState =
  /** `NEXT_PUBLIC_LIBRARY=0`: the kill switch. */
  | "library_off"
  /** IndexedDB missing, or `open()` failed. */
  | "library_unavailable"
  /** A marker names a library that is gone (the browser cleared it). */
  | "library_removed"
  /** The installed Safari app starts with its own, empty library. */
  | "installed_safari_empty"
  | "first_run"
  /** Documents to show. */
  | "documents";

export function mainAreaState(input: {
  enabled: boolean;
  available: boolean;
  documentCount: number;
  /** The `localStorage` marker (`readEvictionMarker`). */
  marker: string | null;
  /** `LibraryDb.evictionSentinel`. */
  sentinel: string | null;
  engine: BrowserEngine;
  standalone: boolean;
}): MainAreaState {
  if (!input.enabled) return "library_off";
  if (!input.available) return "library_unavailable";
  if (input.documentCount > 0) return "documents";
  // The marker is the `localStorage` one (`eviction.ts`); the §3.4 marker
  // cookie waits for owner question Q3 and would be one more input here.
  if (libraryWasCleared(input.marker, input.sentinel)) return "library_removed";
  if (input.engine === "webkit" && input.standalone)
    return "installed_safari_empty";
  return "first_run";
}

export type StateAction =
  | "new_document"
  | "import"
  | "import_backup"
  | "start_empty"
  | "open_sandbox"
  | "export_all"
  | "keep_my_documents"
  | "back_up_to_folder"
  | "how_to_install"
  | "open_trash"
  | "empty_trash"
  | "try_again"
  | "remind_in_a_week"
  | "dont_remind_again"
  | "reload"
  | "reconnect_folder"
  | "choose_another_folder";

export type StateCopy = {
  title?: string;
  lines: string[];
  actions: StateAction[];
  /** A text link after the actions (§9 "link: …"). */
  link?: { label: string; action: StateAction };
};

export const MAIN_AREA_COPY: Record<
  Exclude<MainAreaState, "documents">,
  StateCopy
> = {
  library_off: {
    lines: [
      "My documents is turned off on this site for now. Your documents are still stored in this browser.",
    ],
    actions: ["export_all"],
  },
  library_unavailable: {
    lines: [
      "This browser isn't letting TinyDocy store documents. Check that site data is allowed for this site, or use another browser. The public sandbox still works.",
    ],
    actions: ["open_sandbox"],
  },
  library_removed: {
    lines: [
      "Your browser removed the documents stored here. This happens when it needs space, or after a period without visits in Safari. If you have a backup, you can bring them back.",
    ],
    actions: ["import_backup", "start_empty"],
  },
  installed_safari_empty: {
    lines: [
      "This app has its own library, separate from Safari. To bring documents over, export them in Safari and import them here.",
    ],
    actions: ["import"],
  },
  first_run: {
    title: "My documents",
    lines: [
      "Documents you create here are saved in this browser on this device. They aren't shared and aren't sent to our server.",
      "Had documents here before? Your browser may have removed them.",
    ],
    actions: ["new_document", "import"],
    link: { label: "Try the public Playground", action: "open_sandbox" },
  },
};

// ---------------------------------------------------------------------------
// Storage card (Settings › Storage, the chip popover)

export type StorageCardVariant =
  | "persistent"
  | "not_persistent"
  | "refused"
  | "safari";

export type StorageCardInput = {
  engine: BrowserEngine;
  standalone: boolean;
  /** `persisted()`. */
  persisted: boolean;
  /** **Keep my documents** was clicked and `persist()` said no. */
  persistRefused: boolean;
  /** `estimate().usage`, or null when unknown. */
  usage: number | null;
  /** The browser can pick a backup folder (`showDirectoryPicker`). */
  canPickFolder: boolean;
};

/** "About 12 MB used." (whole megabytes; never a false precision). */
export function usageLine(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null;
  const mb = bytes / (1024 * 1024);
  // Proposed copy (§9 shows only "About 12 MB used."): owner to confirm.
  if (mb < 1) return "Less than 1 MB used.";
  if (mb >= 1024) return `About ${(mb / 1024).toFixed(1)} GB used.`;
  return `About ${Math.round(mb)} MB used.`;
}

const PRIVATE_WINDOW_LINE =
  "In a private window, everything here is deleted when you close the window.";

export function storageCardVariant(
  input: Pick<
    StorageCardInput,
    "engine" | "standalone" | "persisted" | "persistRefused"
  >,
): StorageCardVariant {
  // A Safari tab is capped at 7 days whatever `persisted()` says.
  if (input.engine === "webkit" && !input.standalone) return "safari";
  if (input.persisted) return "persistent";
  return input.persistRefused ? "refused" : "not_persistent";
}

export function storageCard(input: StorageCardInput): StateCopy & {
  variant: StorageCardVariant;
} {
  const variant = storageCardVariant(input);
  const usage = usageLine(input.usage);
  const extra = [usage, PRIVATE_WINDOW_LINE].filter(
    (line): line is string => line !== null,
  );
  const folder: StateAction[] = input.canPickFolder
    ? ["back_up_to_folder"]
    : [];
  switch (variant) {
    case "safari":
      return {
        variant,
        lines: [
          "Safari deletes this site's data if you don't open TinyDocy for 7 days of browsing. Back up regularly, or add TinyDocy to your Dock or Home Screen. The installed app starts with an empty library.",
          ...extra,
        ],
        actions: ["export_all", "how_to_install"],
      };
    case "persistent":
      return {
        variant,
        lines: [
          "Your browser has agreed to keep these documents unless you clear this site's data. A backup still protects you if this device is lost.",
          ...extra,
        ],
        actions: ["export_all", ...folder],
      };
    case "refused":
      return {
        variant,
        lines: [
          "Your browser didn't agree. It decides on its own; installing TinyDocy or bookmarking it often helps. Keep a backup either way.",
          ...extra,
        ],
        actions: ["export_all"],
      };
    default:
      return {
        variant,
        lines: [
          "Your browser may delete these documents to free up space, without asking. Keep a backup.",
          ...extra,
        ],
        actions: ["keep_my_documents", "export_all", ...folder],
      };
  }
}

// ---------------------------------------------------------------------------
// Banners

/** "Can't save" (`role="alert"`): the reason in brackets. */
export function cantSaveCopy(code: string): StateCopy {
  const reason =
    code === "quota_exceeded"
      ? "storage is full"
      : "the browser refused to save";
  return {
    lines: [
      `Can't save changes in this browser right now (${reason}). Keep this tab open; your changes are kept here and will be saved when space is freed.`,
    ],
    actions: ["export_all", "empty_trash", "try_again"],
  };
}

/** "Storage almost full", with whole megabytes left. */
export function storageAlmostFullCopy(left: number): StateCopy {
  const mb = Math.max(0, Math.floor(left / (1024 * 1024)));
  return {
    lines: [
      `This browser is almost out of space for TinyDocy (about ${mb} MB left). Export a backup and remove documents you don't need.`,
    ],
    actions: ["export_all", "open_trash"],
  };
}

/**
 * The reminder card: "You changed 4 documents since your last backup on
 * 2 Nov." The "…since you started" form, before any backup, is proposed
 * copy (not in §9): owner to confirm.
 */
export function reminderCardCopy(input: {
  changed: number;
  lastExportAt: number | null;
  offerDontRemind: boolean;
  locale?: string;
}): StateCopy {
  const docs =
    input.changed === 1 ? "1 document" : `${input.changed} documents`;
  const since =
    input.lastExportAt === null
      ? "since you started"
      : `since your last backup on ${new Intl.DateTimeFormat(input.locale, {
          day: "numeric",
          month: "short",
        }).format(input.lastExportAt)}`;
  return {
    title: "Back up your documents",
    lines: [`You changed ${docs} ${since}.`],
    actions: [
      "export_all",
      "remind_in_a_week",
      ...(input.offerDontRemind ? (["dont_remind_again"] as const) : []),
    ],
  };
}

export const FOLDER_COPY = {
  needsPermission: {
    lines: ["Reconnect your backup folder to keep backing up."],
    actions: ["reconnect_folder"],
  } satisfies StateCopy,
  failing: (folder: string): StateCopy => ({
    lines: [
      `Backups aren't being written to "${folder}". Your documents are still in this browser.`,
    ],
    actions: ["choose_another_folder"],
  }),
};

/** Documents changed after `since` (`docs.by_modified`, keys only). */
export function countChangedSince(
  library: LibraryDb,
  since: number | null,
  keyRange: typeof IDBKeyRange = globalThis.IDBKeyRange,
): Promise<number> {
  return library.run<number>(
    [STORES.docs],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const index = tx.objectStore(STORES.docs).index("by_modified");
      const request =
        since === null
          ? index.count()
          : index.count(keyRange.lowerBound(since, true));
      request.onsuccess = guard(() => done(request.result));
    },
  );
}

// ---------------------------------------------------------------------------
// Delete my library (§6.5)

/** [Delete everything] stays disabled this long ("Available in 2 seconds"). */
export const DELETE_CONFIRM_DELAY_MS = 2000;

/**
 * The §6.5 dialog's question. The dialog owns its [Delete everything]
 * (disabled for `DELETE_CONFIRM_DELAY_MS`) and [Cancel] buttons; `actions`
 * lists only [Export all…].
 */
export function deleteLibraryCopy(documentCount: number): StateCopy {
  const lines =
    documentCount === 0
      ? // Proposed copy (§6.5 counts documents): owner to confirm.
        "Delete the library stored in this browser? This can't be undone."
      : `Delete ${documentCount === 1 ? "1 document" : `all ${documentCount} documents`} stored in this browser? This can't be undone. Export a backup first if you might need them.`;
  return { lines: [lines], actions: documentCount === 0 ? [] : ["export_all"] };
}

/**
 * Proposed copy (not in §9; owner to confirm) for the states a delete in
 * another tab causes:
 * - `deletedElsewhere`: this tab gets `library_deleted` (`library-db.ts`);
 *   the root drops its queued edits and disarms `beforeunload`.
 * - `deleteBlocked`: the deleting tab's `onBlocked`, while another tab
 *   holds the library open.
 */
export const DELETE_ELSEWHERE_COPY = {
  deletedElsewhere: {
    lines: [
      "Your documents in this browser were deleted from another tab. Reload to start an empty library.",
    ],
    actions: ["reload"],
  } satisfies StateCopy,
  deleteBlocked: {
    lines: [
      "Close your other TinyDocy tabs to finish deleting. The documents are deleted as soon as they close.",
    ],
    actions: [],
  } satisfies StateCopy,
};
