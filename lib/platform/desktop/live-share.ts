/**
 * The renderer's half of going live (P4.4b; plan §5.4): it ties the
 * consent and share calls in main (`share.*`, P4.4a), the provider
 * (`SyncAttachment`) and the sync driver together for one open document.
 *
 * **Share** (`startShare`):
 * 1. `share.start`: main's consent window; Cancel ends here (`declined`).
 * 2. Attach the provider with the edit token main handed back and wait for
 *    its first sync: the document reaches the server (images first, P4.4d).
 * 3. `share.commit`: main waits for the server's commit and turns the
 *    share live. Only now does a link exist.
 * Any failure, `abort` (Cancel in the chip, the window closing) or a sync
 * that doesn't come within {@link UPLOAD_TIMEOUT_MS} calls `share.cancel`:
 * main stops the pending share, and nothing is published.
 *
 * **Open a live document** (`openLive`): a `SyncDriver` over the stored
 * state, dialling with `share.connection`'s token and persisting through
 * `share.setStatus`.
 *
 * No secret is kept here beyond the token the provider holds while open.
 */

import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

import type {
  CallArgs,
  CallChannel,
  CallResult,
  IpcResult,
  ShareStateValue,
} from "@/desktop/shared/ipc-contract";
import { isRemoteOrigin } from "@/lib/platform/local-session";
import type { SyncAttachment } from "@/lib/platform/sync-attachment";
import {
  JOINING,
  type SyncState,
  syncStateFromRemote,
} from "@/lib/sync/doc-sync-state";
import { type DriverClock, SyncDriver } from "@/lib/sync/sync-driver";

/** How long the first upload may take before the share is given up. */
export const UPLOAD_TIMEOUT_MS = 60_000;

type Invoke = <C extends CallChannel>(
  channel: C,
  args: CallArgs<C>,
) => Promise<IpcResult<CallResult<C>>>;

export type LiveShareDeps = {
  invoke: Invoke;
  attachment: SyncAttachment;
  clock: DriverClock;
  random: () => number;
};

export type ShareOutcome =
  | { kind: "live"; shareId: string }
  | { kind: "declined" }
  | { kind: "failed"; code: string };

export type LiveDoc = { docId: string; doc: Y.Doc; awareness: Awareness };

/** Share: consent, upload, commit. Never leaves a pending share behind. */
export async function startShare(
  deps: LiveShareDeps,
  target: LiveDoc,
  options: {
    identity?: { name: string; color: string };
    signal?: AbortSignal;
  } = {},
): Promise<ShareOutcome> {
  const started = await deps.invoke("share.start", {
    docId: target.docId,
    ...(options.identity ? { identity: options.identity } : {}),
  });
  if (!started.ok) return { kind: "failed", code: started.error.code };
  const connection = started.value.connection;
  if (!started.value.started || !connection) return { kind: "declined" };

  return uploadAndCommit(deps, target, connection, options.signal);
}

/**
 * Reset link (P4.4a's `share.reset`): main makes a new pending share; it
 * goes live through the same upload and commit as a first share, and is
 * cancelled (stopped on the server) on any failure.
 */
export async function resetShare(
  deps: LiveShareDeps,
  target: LiveDoc,
  signal?: AbortSignal,
): Promise<ShareOutcome> {
  const reset = await deps.invoke("share.reset", { docId: target.docId });
  if (!reset.ok) return { kind: "failed", code: reset.error.code };
  return uploadAndCommit(deps, target, reset.value, signal);
}

/** Step 2 and 3: the first sync reaches the server, then main commits. */
async function uploadAndCommit(
  deps: LiveShareDeps,
  target: LiveDoc,
  connection: {
    server: string;
    documentName: string;
    token: string;
  },
  signal: AbortSignal | undefined,
): Promise<ShareOutcome> {
  const cancel = async (code: string): Promise<ShareOutcome> => {
    await deps.invoke("share.cancel", { docId: target.docId });
    return { kind: "failed", code };
  };

  const synced = await new Promise<string | null>((resolve) => {
    let settled = false;
    let detach = () => {};
    const finish = (code: string | null) => {
      if (settled) return;
      settled = true;
      stopTimer();
      signal?.removeEventListener("abort", onAbort);
      detach();
      resolve(code);
    };
    const onAbort = () => finish("cancelled");
    const stopTimer = deps.clock.setTimer(UPLOAD_TIMEOUT_MS, () =>
      finish("offline"),
    );
    if (signal?.aborted) {
      finish("cancelled");
      return;
    }
    signal?.addEventListener("abort", onAbort);
    const close = deps.attachment.attach({
      doc: target.doc,
      awareness: target.awareness,
      serverUrl: connection.server,
      name: connection.documentName,
      token: connection.token,
      role: "edit",
      onSignal: (signal) => {
        if (signal.type === "SYNCED") finish(null);
        else if (signal.type === "REFUSED") finish(signal.reason);
        else if (signal.type === "CAPTIVE") finish("captive");
        else finish("offline");
      },
    });
    // A signal during `attach` already finished: close it now.
    if (settled) close();
    else detach = close;
  });
  if (synced !== null) return cancel(synced);
  // Cancelled while the upload finished: never commit after a Cancel.
  if (signal?.aborted) return cancel("cancelled");
  const committed = await deps.invoke("share.commit", { docId: target.docId });
  if (!committed.ok) return cancel(committed.error.code);
  return { kind: "live", shareId: committed.value.shareId };
}

/**
 * A live (or paused, view-only, ended) document's driver, or null for a
 * Local one. The caller stops it when the document closes. `known` is a
 * row the caller already read (`share.state`), so one read decides both
 * "Local or not" and the driver (#355 review: a second read that failed
 * made a shared document look Local).
 */
export async function openLive(
  deps: LiveShareDeps,
  target: LiveDoc,
  onState: (state: SyncState) => void,
  known?: ShareStateValue,
): Promise<SyncDriver | null> {
  let row = known;
  if (row === undefined) {
    const stored = await deps.invoke("share.state", { docId: target.docId });
    if (!stored.ok) return null;
    row = stored.value;
  }
  if (row === null || row.status === "pending") return null;
  return new SyncDriver({
    // A join that hasn't received content starts as Joining (P4.5).
    initial:
      row.status === "joining"
        ? JOINING
        : syncStateFromRemote({
            status: row.status,
            statusReason: row.statusReason,
          }),
    clock: deps.clock,
    random: deps.random,
    onState,
    persist: (next) => {
      if (next === null) return;
      void deps.invoke("share.setStatus", {
        docId: target.docId,
        status: next.status,
        statusReason: next.statusReason,
      });
    },
    connect: (onSignal) => {
      let detach: (() => void) | null = null;
      let closed = false;
      void deps
        .invoke("share.connection", { docId: target.docId })
        .then((connection) => {
          if (closed) return;
          if (!connection.ok) {
            onSignal({ type: "SOCKET_DOWN" });
            return;
          }
          detach = deps.attachment.attach({
            doc: target.doc,
            awareness: target.awareness,
            serverUrl: connection.value.server,
            name: connection.value.documentName,
            token: connection.value.token,
            role: connection.value.role,
            onSignal,
          });
        });
      return () => {
        closed = true;
        detach?.();
      };
    },
  });
}

/**
 * Edits made while the document isn't online (P4.4c): the ones a view-only
 * share will never accept. Remote and storage transactions don't count.
 * `clear` after a sync as editor (they reached the server).
 */
export function trackOfflineEdits(
  doc: Y.Doc,
  online: () => boolean,
): { dirty(): boolean; clear(): void; stop(): void } {
  let dirty = false;
  const onUpdate = (_update: Uint8Array, origin: unknown) => {
    if (typeof origin === "symbol" || isRemoteOrigin(origin)) return;
    if (!online()) dirty = true;
  };
  doc.on("update", onUpdate);
  return {
    dirty: () => dirty,
    clear: () => {
      dirty = false;
    },
    stop: () => doc.off("update", onUpdate),
  };
}

/** Still waiting for a join's first sync (Joining, or paused before it). */
function isJoining(state: SyncState): boolean {
  return (
    state.kind === "joining" ||
    (state.kind === "paused" && state.joining === true)
  );
}

/**
 * A join's first sync is over (P4.5, #333 review): it synced, or the
 * document stopped being a share (Cancel join, Keep as Local, the share
 * ended). Either way the document may be seeded now, so the window marks
 * it synced and it never stays unseedable.
 */
export function leftJoining(previous: SyncState, next: SyncState): boolean {
  return isJoining(previous) && !isJoining(next);
}

/**
 * Whether a state change must fork the offline edits into a Local copy
 * (architecture §6.1 "Downgrade … while edits are unsynced"): the share
 * turned view-only under a document holding edits it never sent. A reset
 * needs no fork: an ended document stays editable, and the copy is kept.
 */
export function shouldFork(
  previous: SyncState,
  next: SyncState,
  dirty: boolean,
): boolean {
  return dirty && previous.kind !== "view_only" && next.kind === "view_only";
}
