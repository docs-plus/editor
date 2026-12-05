/**
 * The status chip as a pure function of `(sync, editability, app health)`
 * (desktop architecture §6.1; plan §5.5). The chip shows one fixed icon and
 * one word; the popover holds the detail and the actions. Every row of the
 * plan's §5.5 tables is here, word for word, and a table test checks each.
 *
 * Read-only reasons from the library or the schema win over sync (their
 * chip is "Read-only"); `view_only` comes from sync itself. App health
 * shows only as the ⚠ on "Local" (§6.1), never over a live state.
 *
 * No React and no editor imports: the desktop shell renders it (P4.4).
 */
import {
  type AppHealth,
  type DocReadOnlyReason,
  healthWarns,
  type SyncState,
  TRANSIENT_RETRY_TRIES,
} from "@/lib/sync/doc-sync-state";

export type ChipIcon =
  | "local"
  | "sharing"
  | "live"
  | "offline"
  | "paused"
  | "view"
  | "ended"
  | "removed"
  | "readonly";

export type ChipAction =
  | "share"
  | "open_settings"
  | "cancel"
  | "try_again"
  | "copy_link"
  | "manage_sharing"
  | "report"
  | "make_local_copy"
  | "update"
  | "download_update"
  | "try_now"
  | "copy_diagnostics"
  | "show_comments"
  | "retry"
  | "open_fork"
  | "keep_as_local"
  | "share_again"
  | "open_link";

export type ChipView = {
  icon: ChipIcon;
  /** The chip's one word. */
  word: string;
  /** The ⚠ beside the word (app health, on Local only). */
  warn: boolean;
  popover: string;
  actions: readonly ChipAction[];
};

export type ChipInput = {
  sync: SyncState;
  readOnly: DocReadOnlyReason | null;
  health: AppHealth;
  /** The document's title, for the Sharing popover. */
  title: string;
  /** The backup folder, for the Backups failing popover. */
  backupFolder?: string;
  /** Whether self-update is verified on this OS (§8, S3): Update vs Download update. */
  selfUpdate?: boolean;
};

/** `2.3 MB`: one decimal, decimal megabytes, as the §5.5 example. */
export function formatMegabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

const view = (
  icon: ChipIcon,
  word: string,
  popover: string,
  actions: readonly ChipAction[],
  warn = false,
): ChipView => ({ icon, word, warn, popover, actions });

export function present(input: ChipInput): ChipView {
  const { sync, readOnly, health } = input;
  if (readOnly === "library_too_new")
    return view(
      "readonly",
      "Read-only",
      "This library was saved by a newer TinyDocy. Update TinyDocy to edit your documents.",
      ["update"],
    );
  if (readOnly === "doc_too_new")
    return view(
      "readonly",
      "Read-only",
      "This document was made with a newer TinyDocy. Update to edit it.",
      ["update"],
    );
  if (readOnly === "unrepairable")
    return view(
      "readonly",
      "Read-only",
      "This document couldn't be repaired, so it opened read-only. Today's copy is kept.",
      ["make_local_copy"],
    );

  switch (sync.kind) {
    case "local": {
      if (sync.shareFailed)
        return view(
          "local",
          "Local",
          "Couldn't finish sharing. Nothing was published.",
          ["try_again"],
        );
      if (health.backupsFailing)
        return view(
          "local",
          "Local",
          `Backups aren't being written to ${input.backupFolder ?? "your backup folder"}. Your documents are safe in the library.`,
          ["open_settings"],
          true,
        );
      return view(
        "local",
        "Local",
        "Only on this device and its backups. Not shared.",
        ["share"],
        healthWarns(health),
      );
    }
    case "sharing":
      return view(
        "sharing",
        "Sharing…",
        `Uploading "${input.title}". The link appears when it's ready.`,
        ["cancel"],
      );
    case "joining":
      return sync.connection === "offline"
        ? view(
            "offline",
            "Offline",
            "You're offline. The live document opens when you reconnect.",
            ["cancel"],
          )
        : view(
            "sharing",
            "Joining…",
            "Opening the live document. Your copy is saved here as it arrives.",
            ["cancel"],
          );
    case "live":
      if (sync.connection === "offline")
        return view(
          "offline",
          "Offline",
          "You're offline. Your changes are saved here and will sync when you reconnect.",
          [],
        );
      return view(
        "live",
        "Live",
        sync.connection === "online"
          ? "Anyone with the link can edit. Changes sync as you type."
          : "Anyone with the link can edit. Connecting…",
        ["copy_link", "manage_sharing", "report"],
      );
    case "paused": {
      const paused = presentPaused(sync, input.selfUpdate ?? true);
      // Paused before a join's first sync: Cancel still gives it up.
      return sync.joining
        ? { ...paused, actions: [...paused.actions, "cancel"] }
        : paused;
    }
    case "view_only":
      return sync.forkedEdits
        ? view(
            "view",
            "View only",
            "The sharer made this view-only. Changes you made offline are in a Local copy.",
            ["open_fork"],
          )
        : view(
            "view",
            "View only",
            "You can read this live document. Ask for an edit link to make changes.",
            ["make_local_copy"],
          );
    case "ended":
      return presentEnded(sync.reason);
    case "removed":
      return view(
        "removed",
        "Removed",
        "The server operator removed this document. The link no longer works. Your copy is kept.",
        ["keep_as_local"],
      );
    case "shares_off":
      return view(
        "paused",
        "Paused",
        "Sharing is turned off on the server right now. Your changes are saved here.",
        [],
      );
  }
}

function presentPaused(
  sync: Extract<SyncState, { kind: "paused" }>,
  selfUpdate: boolean,
): ChipView {
  switch (sync.reason) {
    case "too_large":
      return view(
        "paused",
        "Paused",
        sync.size
          ? `Sync paused: this document is larger than the server allows (${formatMegabytes(sync.size.bytes)} of ${formatMegabytes(sync.size.limit)}). Your changes are saved here.`
          : "Sync paused: this document is larger than the server allows. Your changes are saved here.",
        ["make_local_copy"],
      );
    case "update_needed":
      return view(
        "paused",
        "Paused",
        "Sync paused: this version of TinyDocy is too old for the server. Your changes are saved here.",
        // Download update where self-update isn't verified (§8, S3).
        [selfUpdate ? "update" : "download_update"],
      );
    case "busy":
      return view(
        "paused",
        "Paused",
        "Sync paused: the server is busy. We'll try again shortly.",
        ["try_now"],
      );
    case "refused":
      return view(
        "paused",
        "Paused",
        "Sync paused: the server didn't accept a change. Your changes are saved here.",
        ["make_local_copy", "copy_diagnostics"],
      );
    case "comments_full":
      return view(
        "paused",
        "Paused",
        "This document has more comments than the server allows. Your changes are kept on this computer and aren't syncing. Delete some comments, then choose Retry.",
        ["show_comments", "retry"],
      );
    case "transient":
      // Retries on its own a few times (doc-sync-state), then waits.
      return sync.attempt <= TRANSIENT_RETRY_TRIES
        ? view(
            "paused",
            "Paused",
            "Sync paused: the server turned down a change for now. We'll try again shortly.",
            ["try_now"],
          )
        : view(
            "paused",
            "Paused",
            "Sync paused: the server keeps turning down a change. Your changes are saved here. Choose Retry to try again.",
            ["retry"],
          );
  }
}

function presentEnded(
  reason: Extract<SyncState, { kind: "ended" }>["reason"],
): ChipView {
  switch (reason) {
    case "stopped":
      return view(
        "ended",
        "Ended",
        "The person who shared this stopped sharing. Your copy is kept and still editable.",
        ["keep_as_local", "share_again"],
      );
    case "link_reset":
      return view(
        "ended",
        "Ended",
        "This link was replaced. Ask for the new one. Your copy is kept.",
        ["keep_as_local", "open_link"],
      );
    case "expired":
      return view(
        "ended",
        "Ended",
        "The server deleted this after 30 days without edits. Your copy is kept.",
        ["keep_as_local", "share_again"],
      );
    case "not_found":
      return view(
        "ended",
        "Ended",
        "This live document doesn't exist anymore. Ask for a new link.",
        ["keep_as_local"],
      );
  }
}
