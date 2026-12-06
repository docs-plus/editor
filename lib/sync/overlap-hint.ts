/**
 * The stateless message Hocus sends right before it closes a document with
 * `update_overlap` because someone else wrote the sender's clocks first
 * (#414): the client id and the first clock the server holds with another
 * placement. Client ids aren't authenticated, so an attacker who reads a
 * person's id and next clock from awareness can write there first; the
 * person's session then re-issues its clocks from `clock` on under a fresh
 * client id (`overlap-recovery.ts`) and rejoins.
 *
 * Shared by the server (encode) and the web clients (parse); type imports
 * only, so a session can listen for it without loading the recovery code.
 */

import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

export type OverlapHint = {
  client: number;
  clock: number;
  /**
   * `gc`: the server holds those clocks collected (#421). Absent for a
   * placement or content conflict, and from servers before #428.
   */
  kind?: "gc";
};

const HINT_TYPE = "tinydocy:update_overlap";

const MAX_UINT32 = 0xffff_ffff;

export function encodeOverlapHint({
  client,
  clock,
  kind,
}: OverlapHint): string {
  return JSON.stringify({
    type: HINT_TYPE,
    client,
    clock,
    ...(kind === "gc" ? { kind } : {}),
  });
}

/** The hint in a stateless payload, or null for any other payload. */
export function parseOverlapHint(payload: string): OverlapHint | null {
  if (!payload.includes(HINT_TYPE)) return null;
  try {
    const value: unknown = JSON.parse(payload);
    if (!value || typeof value !== "object") return null;
    const { type, client, clock, kind } = value as Record<string, unknown>;
    if (type !== HINT_TYPE) return null;
    if (!Number.isInteger(client) || !Number.isInteger(clock)) return null;
    const id = client as number;
    const at = clock as number;
    if (id < 0 || id > MAX_UINT32 || at < 0) return null;
    return kind === "gc"
      ? { client: id, clock: at, kind }
      : { client: id, clock: at };
  } catch {
    return null;
  }
}

/**
 * Moves the local awareness state to the document's client id when they
 * differ: after a re-issue, or after Yjs changed the id itself (it does
 * when a remote update writes at it). Peers and the caret plugin tell this
 * session's own state from others' by the document's client id, and the
 * provider drops every state but that one when the socket closes.
 */
export function followClientId(awareness: Awareness, doc: Y.Doc): void {
  if (awareness.clientID === doc.clientID) return;
  const state = awareness.getLocalState();
  awareness.setLocalState(null);
  awareness.clientID = doc.clientID;
  if (state !== null) awareness.setLocalState(state);
}
