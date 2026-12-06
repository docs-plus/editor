import {
  browserLocks,
  type HeldLock,
  holdLock,
  type LocksLike,
  tryLock,
} from "@/lib/web-locks";

/**
 * Which session on this device owns a client id (#422): a Web Lock per
 * document and id, `tinydocy-client/<document>/<id>`. A session holds one
 * for every id it writes under, and takes one (`ifAvailable`) before it
 * treats an id from the device copy as its own, so exactly one open tab
 * re-sends and re-issues each id however many restore the same copy.
 * Awareness can't decide this: it isn't authenticated, and a closed tab's
 * id shows nowhere.
 *
 * The locks live as long as the session: `release()` when it closes, and a
 * page that goes away releases them with it.
 *
 * Without Web Locks (Lockdown Mode, Safari before 15.4) nothing is
 * claimed ({@link supported} is false), and the session falls back to the
 * rule from before #422 (`acknowledged-clocks.ts`). A lock manager that
 * rejects a request (rather than finding the lock taken) counts as none
 * from then on.
 */
export class ClientLocks {
  /** Claims under way or granted, per id; a refused claim is forgotten. */
  private readonly claims = new Map<number, Promise<boolean>>();
  private readonly owned = new Set<number>();
  private readonly held: HeldLock[] = [];
  private released = false;

  constructor(
    readonly documentName: string,
    private locks: LocksLike | null = browserLocks(),
  ) {}

  /** Whether this browser has Web Locks. */
  get supported(): boolean {
    return this.locks !== null;
  }

  /** Whether this session holds `client`'s lock. */
  holds(client: number): boolean {
    return this.owned.has(client);
  }

  /**
   * Takes `client`'s lock unless another session on this device holds it.
   * True once held (until {@link release}); false when taken, released or
   * unsupported.
   */
  claim(client: number): Promise<boolean> {
    const pending = this.claims.get(client);
    if (pending) return pending;
    if (!this.locks || this.released) return Promise.resolve(false);
    const claim = tryLock(
      this.locks,
      `tinydocy-client/${this.documentName}/${client}`,
    ).then(
      (lock) => {
        if (lock && !this.released) {
          this.held.push(lock);
          this.owned.add(client);
          return true;
        }
        lock?.release();
        this.claims.delete(client);
        return false;
      },
      () => {
        // A broken lock manager: fall back to the no-locks rule rather
        // than leave every stored id to a session that doesn't exist.
        this.locks = null;
        this.claims.delete(client);
        return false;
      },
    );
    this.claims.set(client, claim);
    return claim;
  }

  /** The lock a session's sent-clock records are written under (#442). */
  private writerLock(writer: number): string {
    return `tinydocy-sent/${this.documentName}/${writer}`;
  }

  /**
   * Holds `writer`'s lock for as long as the session lives
   * (`sent-record.ts`): while it's held, the writer's records are live.
   * True once held; false when it can't be.
   */
  async holdWriter(writer: number): Promise<boolean> {
    if (!this.locks || this.released) return false;
    try {
      const lock = await holdLock(this.locks, this.writerLock(writer), {});
      if (!lock || this.released) {
        lock?.release();
        return false;
      }
      this.held.push(lock);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Whether `writer`'s session is gone: its lock is free (taken and let go
   * at once). False when held, or without Web Locks.
   */
  async writerGone(writer: number): Promise<boolean> {
    if (!this.locks) return false;
    try {
      const lock = await tryLock(this.locks, this.writerLock(writer));
      lock?.release();
      return lock !== null;
    } catch {
      return false;
    }
  }

  /** Lets every lock go: the session closed. */
  release(): void {
    this.released = true;
    for (const lock of this.held) lock.release();
    this.held.length = 0;
    this.owned.clear();
    this.claims.clear();
  }
}
