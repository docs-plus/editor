/**
 * The packaged app's `DocVersions` (P4.8) over the preload's
 * `window.tinydocy`: `versions.*` channels, each guarded in
 * `desktop/shared/ipc-contract.ts`; a refusal rejects with its code.
 */
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { DocVersions } from "@/lib/platform/doc-versions";

import { IpcCallError } from "./ipc-doc-store";

export function createIpcVersions(bridge: TinydocyBridge): DocVersions {
  const fail = (error: { code: string; retryable: boolean }) =>
    new IpcCallError(error.code, error.retryable);
  return {
    async list(docId) {
      const result = await bridge.invoke("versions.list", { docId });
      if (!result.ok) throw fail(result.error);
      return result.value;
    },
    async read(docId, id) {
      const result = await bridge.invoke("versions.read", { docId, id });
      if (!result.ok) throw fail(result.error);
      return result.value;
    },
    async save(docId, label) {
      const result = await bridge.invoke(
        "versions.save",
        label === null
          ? { docId, kind: "auto" }
          : { docId, kind: "labelled", label },
      );
      if (!result.ok) throw fail(result.error);
      return result.value.id;
    },
  };
}
