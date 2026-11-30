/**
 * Words the desktop's file features share (P2.8b, P2.9b): a snapshot's
 * day and each OS's name for revealing a file. No imports, so the Settings
 * window's chunk takes them without the import and export code.
 */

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
