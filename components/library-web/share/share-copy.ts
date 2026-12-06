/**
 * Sharing copy for My documents (W10; web library §8.3, desktop plan §5.5):
 * desktop's chip table (`present()`), with the lines that name a computer
 * or an app update said for a browser, and the web's consent and
 * stop-sharing key lines. Pure, so a table test checks it.
 */
import type {
  ChipAction,
  ChipView,
} from "@/components/desktop/status-chip/present";
import type { WebConsentDetails } from "@/lib/platform/web/library/web-share-host";
import type { SyncState } from "@/lib/sync/doc-sync-state";

/** §8.3: the consent line every web share shows. */
export const ONLY_KEY_LINE =
  "This browser keeps the only key that can stop or reset this link. If your browser deletes this site’s data, you won’t be able to stop it; the link then ends 30 days after the last edit.";

/** §8.3: the extra line in a Safari tab. */
export const SAFARI_LINE =
  "Safari deletes this site’s data if you don’t open TinyDocy for 7 days of browsing.";

/** §8.3: Manage sharing's footer. */
export const MANAGE_FOOTER = "Stopping this link works only from this browser.";

/** §8.3 (Q2 = a): what a stop-sharing key can do. */
export const STOP_KEY_WARNING =
  "Anyone with this key can stop or reset the link for everyone. Keep it private, like a password.";

/** §8.3: after a reset replaced a saved key. */
export const STALE_KEY_LINE =
  "The old stop-sharing key no longer works. Save the new one?";

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** `1.2 MB`: decimal megabytes, one decimal (plan §5.5). */
export function megabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${mb < 0.1 ? "0.1" : Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

export type ConsentCopy = {
  title: string;
  points: string[];
  /** Lines said as a caution (the only key, Safari, images). */
  cautions: string[];
  size: string;
  /** Over the server's size cap: Share is disabled. */
  blocked: boolean;
};

/** The consent dialog's lines (§8.1: plan §5.4's list, plus §8.3's). */
export function consentCopy(
  details: WebConsentDetails,
  safariTab: boolean,
): ConsentCopy {
  const blocked = details.docBytes > details.maxDocBytes;
  const cautions = [ONLY_KEY_LINE];
  if (safariTab) cautions.push(SAFARI_LINE);
  // The web never uploads images (HOCUS_ASSETS is read-only for it).
  if (details.localImages > 0)
    cautions.push(
      `${plural(details.localImages, "image stays", "images stay")} in this browser. People with the link see a placeholder instead.`,
    );
  return {
    title: `Share “${details.title || "Untitled"}” live?`,
    points: [
      "Anyone with the link can edit. There is no sign-in, so treat the link like a password.",
      "A copy goes to the server, and its operator can read it. The server deletes it after 30 days without edits.",
      "Your copy stays in this browser.",
    ],
    cautions,
    size: blocked
      ? `This document is larger than the server allows (${megabytes(details.docBytes)} of ${megabytes(details.maxDocBytes)}). You can still send a copy.`
      : `Uploads ${megabytes(details.docBytes)}.`,
    blocked,
  };
}

/** What the web handles of the chip's actions (no Comments, no Report). */
const WEB_ACTIONS: ReadonlySet<ChipAction> = new Set([
  "open_fork",
  "share",
  "cancel",
  "try_again",
  "copy_link",
  "manage_sharing",
  "try_now",
  "retry",
  "keep_as_local",
  "share_again",
  "update",
]);

/**
 * Desktop's chip, said for a browser: where it names this computer, its
 * backups or an app update, the web says this browser and a reload.
 */
export function webChip(view: ChipView, state: SyncState): ChipView {
  let popover = view.popover;
  if (state.kind === "local" && !state.shareFailed)
    popover = "Only in this browser on this device. Not shared.";
  else if (state.kind === "paused" && state.reason === "update_needed")
    popover =
      "Sync paused: this page is older than the server. Reload to update. Your changes are saved here.";
  else popover = popover.replace("on this computer", "in this browser");
  return {
    ...view,
    // App health shows on the This browser chip instead.
    warn: false,
    popover,
    actions: view.actions.filter((action) => WEB_ACTIONS.has(action)),
  };
}

/** The web's label for an action where desktop's names the app. */
export function webActionLabel(action: ChipAction, label: string): string {
  return action === "update" ? "Reload" : label;
}

export type StopWithKeyOutcome =
  | "stopped"
  | "already_ended"
  | "not_a_key"
  | "not_found"
  | "offline"
  | "rate_limited"
  | "failed";

/** "Stop a link with a key…": what each answer says. */
export const STOP_WITH_KEY_COPY: Record<StopWithKeyOutcome, string> = {
  stopped: "Sharing stopped. The link no longer works for anyone.",
  already_ended: "This link had already stopped working.",
  not_a_key:
    "That isn’t a stop-sharing key. It starts with “tinydocy-stop.1.”.",
  not_found:
    "This key doesn’t match a live link. Check that you pasted the whole key.",
  offline: "You’re offline. Connect, then try again.",
  rate_limited: "The server is busy. Try again in a minute.",
  failed: "Couldn’t stop the link. Try again.",
};

/** An answer's code, as the dialog words it. */
export function stopWithKeyOutcome(
  result:
    | { ok: true; value: "stopped" | "already_ended" }
    | { ok: false; error: "not_a_key" }
    | { ok: false; error: { code: string } },
): StopWithKeyOutcome {
  if (result.ok) return result.value;
  if (result.error === "not_a_key") return "not_a_key";
  const { code } = result.error;
  if (code === "not_found" || code === "forbidden") return "not_found";
  if (code === "offline" || code === "captive") return "offline";
  if (code === "rate_limited") return "rate_limited";
  return "failed";
}

/** §8.1: the join question, before anything is stored. */
export function joinQuestion(role: "edit" | "view"): {
  title: string;
  description: string;
} {
  return {
    title: "Add this live document to My documents?",
    description:
      role === "edit"
        ? "Anyone with the link can edit it. Your copy is saved in this browser and syncs while you’re online."
        : "You can read it; only people with the edit link can change it. Your copy is saved in this browser.",
  };
}

/** Why a join didn't add the document. */
export function joinFailure(code: string): string {
  switch (code) {
    case "not_found":
      return "This live document doesn’t exist anymore. Ask for a new link.";
    case "sharing_stopped":
      return "The person who shared this stopped sharing.";
    case "forbidden":
      return "This document is already in My documents, from another link.";
    case "offline":
    case "captive":
      return "You’re offline. Connect, then try again.";
    case "rate_limited":
      return "The server is busy. Try again in a minute.";
    default:
      return "Couldn’t add this document. Try again.";
  }
}
