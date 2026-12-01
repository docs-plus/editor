/**
 * Words the desktop's file features share (P2.8b, P2.9b): a snapshot's
 * day, a backup's time, why backups fail, and each OS's name for
 * revealing a file. No runtime imports, so the Settings window's chunk
 * takes them without the import and export code.
 */
import type {
  BackupProblem,
  ExportStatus,
} from "@/desktop/shared/ipc-contract";

/** "Today", "Yesterday" or "Wed 12 Nov" for a `YYYY-MM-DD` day. */
export function dayLabel(date: string, today: Date = new Date()): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const start = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const diff = Math.round((start.getTime() - day.getTime()) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** The OS's name for revealing a file (UX §2.2 and §9). */
export function revealLabel(userAgent: string = navigator.userAgent): string {
  if (/Mac/i.test(userAgent)) return "Show in Finder";
  if (/Windows/i.test(userAgent)) return "Show in File Explorer";
  return "Show in Files";
}

/** "today, 09:12", "yesterday, 18:40" or "Wed 12 Nov, 09:12". */
export function backupTime(at: number, now = new Date()): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = dayLabel(
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    now,
  );
  const time = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${/^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day}, ${time}`;
}

/** Why backups aren't being written (UX §5.1), for Settings and the footer popover. */
export const BACKUP_PROBLEM_REASONS: Record<BackupProblem, string> = {
  permission: "TinyDocy isn't allowed to write to this folder.",
  disk_full: "The disk is full.",
  missing:
    "The folder can't be found, or it isn't the one TinyDocy was backing up to. If it's back, choose it again with Change Folder….",
  unsafe:
    "Its Deleted or assets folder links to somewhere else, so TinyDocy won't write there.",
  unavailable: "TinyDocy couldn't read the library.",
};

/** "1 document", "214 documents". */
export const documents = (n: number) => `${n} document${n === 1 ? "" : "s"}`;

/** Export all's progress or result line (UX §5.4). */
export function exportLine(status: ExportStatus): string | null {
  if (status.running)
    return status.total === 0
      ? "Preparing the export…"
      : `Exporting ${status.done} of ${status.total}…`;
  const result = status.result;
  if (!result) return null;
  const where = status.folder ?? "the folder you chose";
  if (result.outcome === "failed")
    return `Couldn't export to ${where}. Reason: ${BACKUP_PROBLEM_REASONS[result.problem ?? "unavailable"]}`;
  if (result.outcome === "cancelled")
    return `Export stopped. ${result.exported} of ${documents(result.total)} were exported to ${where}.`;
  const markdown =
    result.markdownFailed > 0
      ? ` ${documents(result.markdownFailed)} couldn't be written as Markdown; ${result.markdownFailed === 1 ? "its .tinydoc file is" : "their .tinydoc files are"} there.`
      : "";
  const failed =
    result.failed > 0
      ? ` ${documents(result.failed)} couldn't be written at all.`
      : "";
  const skipped =
    result.skipped > 0
      ? ` ${documents(result.skipped)} ${result.skipped === 1 ? "was" : "were"} deleted while exporting.`
      : "";
  return `Exported ${documents(result.exported)} to ${where}.${markdown}${failed}${skipped}`;
}
