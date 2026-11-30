/**
 * The derive queue's storage on desktop (offline data-model revision
 * §4.3, LK4a): `derive.next` and `derive.put` over the preload's
 * `window.tinydocy`. Main skips documents open in an editor, remembers
 * what it handed this window, and forwards a `derive.put` only for those
 * or for a document this window holds (SEC-003).
 *
 * Main answers every call with an `IpcResult` and never throws across IPC
 * (an `ipcRenderer.invoke` rejection would lose the code), so a refusal
 * arrives with its storage code and rejects here as a `DeriveCallError`
 * carrying it: `invalid_argument` skips the document, a library refusal
 * (`library_read_only`, `library_too_new`…) stops the queue, anything else
 * waits for the next `wake()`.
 *
 * Until P2.5b's direct port, every call crosses main (`client.ts` path).
 */
import type { IpcResult, TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { DeriveCallError } from "@/lib/links/derive-queue";
import type { DeriveStorage } from "@/lib/links/derive-worker-protocol";

function unwrap<T>(op: string, result: IpcResult<T>): T {
  if (result.ok) return result.value;
  const { code } = result.error;
  throw new DeriveCallError(`${op}: ${code}`, code);
}

export function createIpcDeriveStorage(bridge: TinydocyBridge): DeriveStorage {
  return {
    async nextDerive(skip) {
      return unwrap(
        "derive.next",
        await bridge.invoke("derive.next", { skip: [...skip] }),
      );
    },
    async putDerived(docId, atSeq, rows) {
      return unwrap(
        "derive.put",
        await bridge.invoke("derive.put", {
          docId,
          atSeq,
          rows: {
            links: [...rows.links],
            headings: [...rows.headings],
            title: rows.title,
            snippet: rows.snippet,
          },
        }),
      );
    },
  };
}
