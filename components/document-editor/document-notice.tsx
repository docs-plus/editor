"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n/t-core";
import { CopyIcon, RefreshCwIcon } from "@/lib/icons";
import type { ReadOnlyReason } from "@/lib/platform/doc-session";
import { useDocSession } from "@/lib/platform/doc-session-context";
import type { SchemaGuardState } from "@/lib/schema-guard";
import type { CopyOutcome, CopyProgress } from "@/lib/tab-copy";

const GUARD_OUTDATED: SchemaGuardState = "outdated";
const GUARD_UNREPAIRABLE: SchemaGuardState = "unrepairable";

// The sandbox's refusals, as `DocSession` reports them (`ReadOnlyReason`).
// Literals, not collab-session's constants: the editor must not import it.
const CLIENT_OUTDATED: ReadOnlyReason = "client_outdated";
const TOO_LARGE: ReadOnlyReason = "document_too_large";

function noticeText(reason: string, canCopy: boolean): string {
  switch (reason) {
    case TOO_LARGE:
      return canCopy
        ? t(
            "core.notice.tooLargeCopy",
            "This document is over the size limit, so new changes can't be saved. Copy it to a new document to keep editing.",
          )
        : t(
            "core.notice.tooLarge",
            "This document is over the size limit, so new changes can't be saved. Copy what you need into a new tab.",
          );
    case "document_deleted" satisfies ReadOnlyReason:
      return t(
        "core.notice.deleted",
        "This document was deleted. You're seeing your device's last copy; copy what you need into a new tab.",
      );
    case "offline_budget" satisfies ReadOnlyReason:
      return t(
        "core.notice.offline",
        "You've made a lot of changes offline. Editing resumes when you're back online; nothing is lost.",
      );
    case "update_overlap" satisfies ReadOnlyReason:
      return t(
        "core.notice.overlap",
        "The server kept turning down this document's latest changes, so syncing paused. Your changes on this device are kept; reload to try again.",
      );
    case "server_busy" satisfies ReadOnlyReason:
      return t(
        "core.notice.serverBusy",
        "The server is busy right now, so this document can't load or save. Your changes on this device are kept; reload in a few minutes to try again.",
      );
    case "schema_rejected" satisfies ReadOnlyReason:
      return t(
        "core.notice.rejected",
        "The server didn't accept this document's latest changes. Your changes on this device are kept.",
      );
    case CLIENT_OUTDATED:
    case GUARD_OUTDATED:
      return t(
        "core.notice.outdated",
        "A newer TinyDocy is available. Reload to keep editing; your changes on this device are kept.",
      );
    case GUARD_UNREPAIRABLE:
      return t(
        "core.notice.unrepairable",
        "This document can't be edited in this version.",
      );
    default:
      return t(
        "core.notice.readOnly",
        "New changes to this document can't be saved.",
      );
  }
}

const RELOAD_REASONS = new Set<string>([
  CLIENT_OUTDATED,
  GUARD_OUTDATED,
  "update_overlap" satisfies ReadOnlyReason,
  "server_busy" satisfies ReadOnlyReason,
]);

/** How long Reload waits for device copies before reloading anyway. */
const RELOAD_FLUSH_TIMEOUT_MS = 2000;

/**
 * Flushes the device copies, then reloads, after `timeoutMs` at the latest
 * and also when the flush fails: a stuck IndexedDB must not trap the user
 * on an outdated bundle.
 */
export async function reloadAfterFlush(
  flush: () => Promise<void>,
  reload: () => void,
  timeoutMs = RELOAD_FLUSH_TIMEOUT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([flush(), timeout]);
  } catch (error) {
    console.warn("Saving device copies before reload failed:", error);
  } finally {
    clearTimeout(timer);
  }
  reload();
}

/**
 * Saves pending edits through the open `DocSession` (the sandbox's device
 * copies on the web), then loads the newer bundle.
 */
function ReloadButton() {
  const docSession = useDocSession();
  const [reloading, setReloading] = useState(false);
  const reload = () => {
    setReloading(true);
    return reloadAfterFlush(
      () => docSession.flush(),
      () => location.reload(),
    );
  };
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={reloading}
      onClick={() => void reload()}
    >
      <RefreshCwIcon aria-hidden="true" />
      {t("core.notice.reload", "Reload")}
    </Button>
  );
}

/** What Copy is doing, or how its last try ended. */
type CopyState = CopyProgress | Exclude<CopyOutcome, "copied"> | "idle";

/** The status line under Copy; empty while there is nothing to say. */
function copyStatus(state: CopyState): string {
  switch (state) {
    case "saving":
      return t("core.notice.copySaving", "Still saving the copy…");
    case "tab_limit":
      return t(
        "core.notice.copyTabLimit",
        "You have the most tabs allowed. Close one, then copy again.",
      );
    case "offline":
      return t(
        "core.notice.copyOffline",
        "You're offline. Try again once you're back online.",
      );
    case "failed":
      return t(
        "core.notice.copyFailed",
        "The copy couldn't be saved. Check your connection and try again.",
      );
    default:
      return "";
  }
}

/**
 * Copy to a new document (#431): the content without its history, in a new
 * tab that opens once the server has it. A failure keeps this document
 * open and says so; trying again resumes the same copy.
 *
 * While copying, the button is `aria-disabled`, not `disabled`, so keyboard
 * focus stays on it. Its status line is its own `role="status"`, outside
 * the notice's alert, and stays in the page while empty, so what fills it
 * is announced.
 */
function CopyButton({
  onCopy,
}: {
  onCopy: (
    onProgress: (progress: CopyProgress) => void,
  ) => Promise<CopyOutcome>;
}) {
  const [state, setState] = useState<CopyState>("idle");
  const busy = state === "copying" || state === "saving";
  const copy = async () => {
    if (busy) return;
    setState("copying");
    const outcome = await onCopy(setState).catch((): CopyOutcome => "failed");
    // Copied: this document's editor is closing, or no longer shown.
    setState(outcome === "copied" ? "idle" : outcome);
  };
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        aria-disabled={busy}
        onClick={() => void copy()}
      >
        <CopyIcon aria-hidden="true" />
        {busy
          ? t("core.notice.copying", "Copying…")
          : t("core.notice.copy", "Copy to a new document")}
      </Button>
      <p role="status">{copyStatus(state)}</p>
    </>
  );
}

/**
 * Why this document can't be edited: a server refusal (size, deleted,
 * outdated client, schema, server busy) or the schema guard (`outdated`, `unrepairable`).
 * `onCopy`, from a host that can make documents, offers a copy when the
 * document is over the size limit.
 */
export function DocumentNotice({
  reason,
  onCopy,
}: {
  reason: string;
  onCopy?: (
    onProgress: (progress: CopyProgress) => void,
  ) => Promise<CopyOutcome>;
}) {
  // The web library's lease banner explains it, with Edit here (§9); a
  // view-only share says "View only" in its own bar (or chip), and isn't
  // a failure to save.
  if (
    reason === ("open_elsewhere" satisfies ReadOnlyReason) ||
    reason === ("view_only" satisfies ReadOnlyReason)
  )
    return null;
  const canCopy = reason === TOO_LARGE && onCopy !== undefined;
  return (
    <div className="document-size-notice">
      <p role="alert">{noticeText(reason, canCopy)}</p>
      {RELOAD_REASONS.has(reason) && <ReloadButton />}
      {canCopy && <CopyButton onCopy={onCopy} />}
    </div>
  );
}
