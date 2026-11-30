/**
 * Which library revs an index already reflects, for its change feed
 * (`RpcLibraryIndex.indexChanged`): every rev up to its last load, and the
 * revs its own writes produced since (applied optimistically). Main merges
 * a burst of changes into one `index.changed` (`index-fanout.ts`) that
 * spans `[fromRev, rev]`, so one highest-rev watermark is not enough: a
 * foreign change at N merged with this window's own write at N + 1 would
 * be skipped forever. A span is covered only when every rev in it is.
 */

/** Own revs kept between loads; past it the oldest go (a reload, not a miss). */
export const MAX_OWN_REVS = 1024;
/** A span wider than this is never treated as covered. */
const MAX_SPAN = 4096;

export class RevLedger {
  private loaded = 0;
  private readonly own = new Set<number>();

  /** A read that reflects the whole library up to `rev`. */
  loadedAt(rev: number): void {
    if (rev <= this.loaded) return;
    this.loaded = rev;
    for (const own of this.own) if (own <= rev) this.own.delete(own);
  }

  /** One of this index's own writes produced `rev`. */
  wrote(rev: number): void {
    if (rev <= this.loaded) return;
    this.own.add(rev);
    if (this.own.size > MAX_OWN_REVS) this.own.delete(Math.min(...this.own));
  }

  /** Every rev in `[from, to]` is reflected here. */
  covers(from: number, to: number): boolean {
    if (to < from || to - from > MAX_SPAN) return false;
    for (let rev = Math.max(from, this.loaded + 1); rev <= to; rev += 1)
      if (!this.own.has(rev)) return false;
    return true;
  }
}
