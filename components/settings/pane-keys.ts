/**
 * The Settings pane list's keys (preferences design §4.7), shared by the
 * desktop window and the web dialog: ↓ and ↑ move to the next and previous
 * pane (wrapping), Home and End to the first and last.
 */
export function stepPane<T extends string>(
  panes: readonly T[],
  pane: T,
  key: string,
): T | null {
  const index = panes.indexOf(pane);
  const last = panes.length - 1;
  if (key === "ArrowDown") return panes[index === last ? 0 : index + 1];
  if (key === "ArrowUp") return panes[index <= 0 ? last : index - 1];
  if (key === "Home") return panes[0];
  if (key === "End") return panes[last];
  return null;
}
