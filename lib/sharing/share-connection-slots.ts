/**
 * Per-IP share connection slots (Gate 4 follow-up "Soft per-IP share
 * socket cap"). Hocuspocus runs `onConnect`, `onAuthenticate` and
 * `onLoadDocument` before `connected`, so counting only established
 * connections let concurrent attaches (up to 100 pending documents per
 * socket) all pass the check. Here an attempt takes a slot when it is
 * first checked (`reserve`). The slot becomes a connection on `connected`
 * (`promote`), or is freed on a refusal the share server sees (`release`).
 * An attempt that dies anywhere else frees its slot after `pendingMs`;
 * that is what makes the cap soft.
 */
export type ShareConnectionSlots = {
  /** Takes a pending slot; false when `limit` connections and slots are held. */
  reserve(ip: string): boolean;
  /** Frees one pending slot (the attempt was refused). */
  release(ip: string): void;
  /** Turns one pending slot into a connection. */
  promote(ip: string): void;
  /** A connection ended. */
  disconnect(ip: string): void;
  /** Connections plus live pending slots. */
  held(ip: string): number;
  /** IPs tracked (for tests). */
  size(): number;
};

export function createShareConnectionSlots({
  limit,
  pendingMs,
  now = Date.now,
}: {
  limit: number;
  pendingMs: number;
  now?: () => number;
}): ShareConnectionSlots {
  const active = new Map<string, number>();
  /** Expiry times of pending slots, oldest first. */
  const pending = new Map<string, number[]>();
  let lastSweep = now();

  function livePending(ip: string, at: number): number[] {
    const slots = pending.get(ip);
    if (!slots) return [];
    while (slots.length > 0 && slots[0] <= at) slots.shift();
    if (slots.length === 0) pending.delete(ip);
    return slots;
  }

  /** Drops expired slots of IPs that never came back. */
  function sweep(at: number): void {
    if (at - lastSweep < pendingMs) return;
    lastSweep = at;
    for (const ip of [...pending.keys()]) livePending(ip, at);
  }

  function dropPending(ip: string): void {
    const slots = livePending(ip, now());
    slots.shift();
    if (slots.length === 0) pending.delete(ip);
  }

  return {
    reserve(ip) {
      const at = now();
      sweep(at);
      const slots = livePending(ip, at);
      if ((active.get(ip) ?? 0) + slots.length >= limit) return false;
      slots.push(at + pendingMs);
      pending.set(ip, slots);
      return true;
    },
    release: dropPending,
    promote(ip) {
      dropPending(ip);
      active.set(ip, (active.get(ip) ?? 0) + 1);
    },
    disconnect(ip) {
      const count = active.get(ip) ?? 0;
      if (count <= 1) active.delete(ip);
      else active.set(ip, count - 1);
    },
    held: (ip) => (active.get(ip) ?? 0) + livePending(ip, now()).length,
    size: () => new Set([...active.keys(), ...pending.keys()]).size,
  };
}
