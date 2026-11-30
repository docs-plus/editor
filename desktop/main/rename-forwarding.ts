/**
 * Renaming a document another window holds (offline revision §4.2, G4):
 * the title heading is the document's only title, and a document is open
 * in at most one window (D-A3), so the rename has to happen in the window
 * that holds it. Main forwards it there (`doc.renameRequested`), waits for
 * that window's `doc.renamed`, and answers the asking window. The holder
 * is never brought forward: the rename comes from the sidebar of another
 * window, which keeps focus.
 *
 * - Only the window main asked may answer a request, once.
 * - A holder that closes or reloads fails the rename
 *   (`library_unavailable`, retryable), and the asking window's index
 *   reverts it.
 * - A holder that doesn't answer in {@link RENAME_TIMEOUT_MS} may still be
 *   applying it (a large document saving): the rename answers
 *   `late: true` instead of failing, the asking window says it may take a
 *   moment and keeps the new title, and the holder's append corrects the
 *   sidebar through `index.changed` either way.
 * - A window may have at most {@link MAX_PENDING_RENAMES} renames waiting.
 *
 * Electron-free: `index.ts` passes `webContents.send`.
 */
import {
  type ErrorCode,
  fail,
  type IpcResult,
  isErrorCode,
  ok,
} from "../shared/errors";
import type { OpenDocRegistry } from "./registry";

export const RENAME_TIMEOUT_MS = 5000;
export const MAX_PENDING_RENAMES = 8;

export type RenameRequest = { requestId: number; docId: string; title: string };

export type RenameForwardingDeps = {
  registry: OpenDocRegistry;
  /** Sends `doc.renameRequested` to `windowId`; false if it is gone. */
  send: (windowId: number, request: RenameRequest) => boolean;
  setTimer?: (ms: number, run: () => void) => () => void;
  timeoutMs?: number;
};

export type RenameAnswer = { forwarded: boolean; late?: boolean };

type Pending = {
  from: number;
  holder: number;
  settle: (result: IpcResult<RenameAnswer>) => void;
  cancel: () => void;
};

export function createRenameForwarding(deps: RenameForwardingDeps) {
  const setTimer =
    deps.setTimer ??
    ((ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  const timeoutMs = deps.timeoutMs ?? RENAME_TIMEOUT_MS;
  const pending = new Map<number, Pending>();
  let nextId = 1;

  const finish = (requestId: number, result: IpcResult<RenameAnswer>) => {
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    entry.cancel();
    entry.settle(result);
  };

  return {
    /** `doc.rename` from `from`. */
    request(
      from: number,
      docId: string,
      title: string,
    ): Promise<IpcResult<RenameAnswer>> {
      const holder = deps.registry.holder(docId);
      if (holder === undefined || holder === from)
        return Promise.resolve(ok({ forwarded: false }));
      let waiting = 0;
      for (const entry of pending.values()) if (entry.from === from) waiting++;
      if (waiting >= MAX_PENDING_RENAMES)
        return Promise.resolve(fail("rate_limited"));
      const requestId = nextId++;
      return new Promise((settle) => {
        const cancel = setTimer(timeoutMs, () =>
          finish(requestId, ok({ forwarded: true, late: true })),
        );
        pending.set(requestId, { from, holder, settle, cancel });
        if (!deps.send(holder, { requestId, docId, title }))
          finish(requestId, fail("library_unavailable"));
      });
    },

    /** `doc.renamed` from `windowId`: only the window asked may answer. */
    answer(
      windowId: number,
      requestId: number,
      done: boolean,
      code: string | undefined,
    ): boolean {
      const entry = pending.get(requestId);
      if (!entry || entry.holder !== windowId) return false;
      const refused: ErrorCode =
        code !== undefined && isErrorCode(code) ? code : "library_unavailable";
      finish(requestId, done ? ok({ forwarded: true }) : fail(refused));
      return true;
    },

    /** The window closed or reloaded: what it was asked fails now. */
    forgetWindow(windowId: number): void {
      for (const [requestId, entry] of pending)
        if (entry.holder === windowId)
          finish(requestId, fail("library_unavailable"));
    },
  };
}
