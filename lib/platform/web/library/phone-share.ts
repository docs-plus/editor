/**
 * The system share sheet on phones (phones and tablets §3.5, §7, PT-D7,
 * PR M24), pure apart from the `navigator` it is handed:
 *
 * - **Two steps.** Preparing a copy may outlast the tap's activation, so
 *   the row first prepares, then offers Share… as a second tap, where
 *   `share()` runs inside a fresh activation.
 * - **`canShare` decides** which rows show Share…: only a file the browser
 *   says it can share. Until M18's device matrix answers, the defaults
 *   are the spec's: HTML may share as a file, Markdown shares as text,
 *   a TinyDocy document and a backup zip only download.
 * - **Cancelling is silent** (`AbortError`); anything else says so and
 *   offers Download.
 */
import type { PhonePlatform } from "./phone-storage";

/** The part of `navigator` the share sheet uses. */
export type ShareNavigator = {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
};

export type ShareOutcome = "shared" | "cancelled" | "failed";

/** The kinds that may be offered as a file to share (spec defaults). */
const SHAREABLE_FILES = new Set(["html"]);

/** Whether Share… shows for a prepared file of `kind`. */
export function canShareFile(
  nav: ShareNavigator,
  kind: string,
  file: File,
): boolean {
  if (!SHAREABLE_FILES.has(kind) || !nav.share || !nav.canShare) return false;
  try {
    return nav.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/** Whether Share as text shows (Markdown). */
export function canShareText(nav: ShareNavigator): boolean {
  return typeof nav.share === "function";
}

async function run(
  nav: ShareNavigator,
  data: ShareData,
): Promise<ShareOutcome> {
  if (!nav.share) return "failed";
  try {
    await nav.share(data);
    return "shared";
  } catch (error) {
    // The person closed the sheet.
    return error instanceof DOMException && error.name === "AbortError"
      ? "cancelled"
      : "failed";
  }
}

/** Shares a prepared file; call it straight from the tap. */
export function shareFile(
  nav: ShareNavigator,
  file: File,
  title: string,
): Promise<ShareOutcome> {
  return run(nav, { files: [file], title });
}

/** Shares Markdown as text (Notes, Mail, chat apps). */
export function shareText(
  nav: ShareNavigator,
  title: string,
  text: string,
): Promise<ShareOutcome> {
  return run(nav, { title, text });
}

export const SEND_COPY = {
  title: "Send a copy",
  note: "A copy won't get your later changes.",
  preparing: (name: string) => `Preparing ${name}…`,
  ready: (name: string) => `${name} is ready.`,
  cantShare: "This browser can't share this file. You can download it.",
  shareFailed: "Couldn't open the share sheet.",
  tinydocDone:
    "Downloaded. Open it on a computer with TinyDocy, or import it in My documents.",
  couldntPrepare: "Couldn't make the file. Try again.",
  copied: "Copied as Markdown.",
  noClipboard:
    "This browser won't let TinyDocy copy. Use Share as text or Download instead.",
} as const;

/**
 * Export all's done line on a phone (§3.5): always a download there, and
 * iOS says where it went.
 */
export function phoneExportDoneText(
  text: string,
  platform: PhonePlatform | null,
): string {
  if (platform === null) return text;
  const where =
    platform === "android"
      ? ""
      : ` On ${platform === "ios" ? "iPhone" : "iPad"}, find it in Files › Downloads.`;
  // "Exported 3 documents." keeps its notes after the first sentence.
  const rest = text.replace(/^Exported \d+ documents?\.\s*/, "");
  return `Backup downloaded.${where}${rest ? ` ${rest}` : ""}`;
}

/**
 * Folder import (§2, §7): hidden on iOS, iPadOS and Android, by platform
 * not width (an iPad at 1,180 px has no folder picker either). M18
 * confirms the pickers on real devices.
 */
export function folderImportAvailable(platform: PhonePlatform | null): boolean {
  return platform === null;
}

export const FOLDER_IMPORT_HIDDEN =
  "To import a folder, use a computer, or import a TinyDocy backup zip.";
