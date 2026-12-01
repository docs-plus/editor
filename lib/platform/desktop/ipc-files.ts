/**
 * The packaged app's `DesktopFiles` (P2.8b) over the preload's
 * `window.tinydocy`: each call is a guarded channel in
 * `desktop/shared/ipc-contract.ts`; a refusal rejects with its code.
 */
import type {
  CallArgs,
  CallChannel,
  CallResult,
  TinydocyBridge,
} from "@/desktop/shared/ipc-contract";
import type { DesktopFiles } from "@/lib/platform/desktop-files";

import { IpcCallError } from "./ipc-doc-store";

export function createIpcFiles(bridge: TinydocyBridge): DesktopFiles {
  const call = async <C extends CallChannel>(
    channel: C,
    args: CallArgs<C>,
  ): Promise<CallResult<C>> => {
    const result = await bridge.invoke(channel, args);
    if (!result.ok)
      throw new IpcCallError(result.error.code, result.error.retryable);
    return result.value;
  };
  return {
    pickImport: () => call("dialog.import", {}),
    pickImportFolder: () => call("dialog.import", { folder: true }),
    read: (jobId, index) => call("import.read", { jobId, index }),
    commit: (jobId, index, doc) =>
      call("import.commit", { jobId, index, ...doc }),
    findSources: (hashes) =>
      call("import.findSources", { hashes: [...hashes] }),
    listDays: () => call("restore.listDays", {}),
    readDay: (date, docId) => call("restore.readDay", { date, docId }),
    exportFile: (request) => call("dialog.export", request),
    shareFile: (request) => call("share.file", request),
    reveal: async (target) =>
      (
        await call(
          "shell.reveal",
          "token" in target ? { token: target.token } : { target: "library" },
        )
      ).shown,
    revealBackup: async (docId) =>
      (await call("backup.revealDoc", { docId })).outcome,
    takeOffered: () => call("import.offered", {}),
    onImportRequested: (listener) =>
      bridge.on("import.requested", () => listener()),
  };
}
