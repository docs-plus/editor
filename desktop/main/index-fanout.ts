/**
 * `index.changed` fan-out with a ceiling (LK4a, T22): every window reloads
 * its sidebar on `index.changed`, and the derive queue writes one document
 * at a time, so a drain would reload every sidebar once per document. T22
 * measured that at 5.9× the typing p95 (focused) against 1.1× without it.
 *
 * The first change after a quiet interval goes out at once (a rename in
 * one window reaches the others with no delay); changes inside the
 * interval are merged into one trailing broadcast with the newest `rev`.
 * Electron-free; `index.ts` passes `webContents.send`.
 */
export type IndexChangeEntry = { kind: "doc" | "folder" | "tag"; id: string };

/** At most one `index.changed` per this many ms while changes keep coming. */
export const INDEX_FANOUT_INTERVAL_MS = 1000;

export type IndexFanoutDeps = {
  send: (rev: number, changes: IndexChangeEntry[]) => void;
  now?: () => number;
  setTimer?: (ms: number, run: () => void) => void;
  intervalMs?: number;
};

export function createIndexFanout(deps: IndexFanoutDeps) {
  const now = deps.now ?? (() => performance.now());
  const setTimer =
    deps.setTimer ?? ((ms, run) => void setTimeout(run, Math.max(0, ms)));
  const interval = deps.intervalMs ?? INDEX_FANOUT_INTERVAL_MS;
  let lastSent = Number.NEGATIVE_INFINITY;
  let pending: { rev: number; changes: Map<string, IndexChangeEntry> } | null =
    null;

  const flush = () => {
    if (!pending) return;
    const { rev, changes } = pending;
    pending = null;
    lastSent = now();
    deps.send(rev, [...changes.values()]);
  };

  return {
    changed(rev: number, changes: readonly IndexChangeEntry[]): void {
      if (!pending) {
        pending = { rev, changes: new Map() };
        const wait = lastSent + interval - now();
        if (wait <= 0) {
          for (const change of changes)
            pending.changes.set(`${change.kind}:${change.id}`, change);
          flush();
          return;
        }
        setTimer(wait, flush);
      }
      pending.rev = Math.max(pending.rev, rev);
      for (const change of changes)
        pending.changes.set(`${change.kind}:${change.id}`, change);
    },
  };
}
