/**
 * Short dates for import copy (UX §5.4: "12 Nov"). Pure and tiny: main
 * (the backup sheet) and the import report share it.
 */
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "12 Nov" (UX §5.4 copy), in local time; "12 Nov 2025" outside `now`'s year. */
export function shortDate(ms: number, now: number = Date.now()): string {
  const date = new Date(ms);
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? day
    : `${day} ${date.getFullYear()}`;
}
