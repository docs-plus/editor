/**
 * The reinstall sheet (UX §5.1 "Reinstall", "After reinstall restore",
 * "Reinstall restore partly failed"), and the same offer for a backup
 * folder another library wrote (two computers sharing one folder).
 *
 * At launch, before this library's first backup pass, main looks for
 * current backup files another library wrote here (`foreignBackups`).
 * - An empty library (a reinstall, or library files that went away) is
 *   asked §5.1's question: "Restore your documents from the 12 Nov
 *   backup?" [Restore] [Start Empty].
 * - A library with documents is asked whether to add the other library's
 *   documents: [Restore] [Not Now].
 * Restore runs Restore from backup's pipeline (`restore.ts`), then the
 * mirror adopts the files (their old copies move to `Deleted/`). Declining
 * is remembered for that other library, so the sheet doesn't come back.
 *
 * Electron-free: storage, the dialogs and the pill are injected.
 */
import type { RestoreReport } from "../../shared/ipc-contract";
import type { StorageCall } from "../doc-handlers";
import type { ForeignBackups } from "./backups";

export type ReinstallQuestion = {
  message: string;
  detail: string;
  restore: string;
  decline: string;
};

export type ReinstallDeps = {
  /** Another library's current files here, leaving out declined libraries. */
  foreignBackups: (
    declined: readonly string[],
  ) => Promise<ForeignBackups | null>;
  adopt: (paths: readonly string[]) => void;
  call: StorageCall;
  /** Restore from backup's pipeline, under the one-restore-at-a-time lock. */
  restore: (
    paths: readonly string[],
  ) => Promise<
    RestoreReport & { restoredPaths: string[]; presentPaths: string[] }
  >;
  /** The backup folder, for display (`~/TinyDocy Backups`). */
  folder: () => string;
  /** The other libraries the person already answered for. */
  declined: () => string[];
  decline: (libraries: readonly string[]) => void;
  /** The native sheet; true for Restore. */
  ask: (question: ReinstallQuestion) => Promise<boolean>;
  /** "212 of 214 documents were restored." [Show Files] [OK]. */
  partlyFailed: (message: string, detail: string) => Promise<void>;
  /** The pill in the window ("Restored 214 documents from …"). */
  notice: (message: string) => void;
  /** "12 Nov" (`file-ops.ts` `shortDate`). */
  day: (at: number) => string;
  log: (event: string, fields?: Record<string, string | number>) => void;
};

const documents = (n: number) => `${n} document${n === 1 ? "" : "s"}`;

/** The sheet's words (UX §5.1), for an empty library or one with documents. */
export function reinstallQuestion(
  found: ForeignBackups,
  empty: boolean,
  folder: string,
  day: (at: number) => string,
): ReinstallQuestion {
  const n = found.files.length;
  const when = found.at === null ? null : day(found.at);
  if (empty)
    return {
      message: when
        ? `Restore your documents from the ${when} backup?`
        : "Restore your documents from the backup?",
      detail: `TinyDocy found ${documents(n)} in ${folder}.`,
      restore: "Restore",
      decline: "Start Empty",
    };
  return {
    message: "Restore the documents in your backup folder?",
    detail: `${folder} has ${documents(n)} from another TinyDocy library${
      when ? ` (backed up ${when})` : ""
    }. Restoring adds the ones this library doesn't have.`,
    restore: "Restore",
    decline: "Not Now",
  };
}

/** Asks, restores and reports; false when nothing was offered or it was declined. */
export async function offerReinstallRestore(
  deps: ReinstallDeps,
): Promise<boolean> {
  const found = await deps.foreignBackups(deps.declined());
  if (!found) return false;
  const [sidebar, trash] = await Promise.all([
    deps.call("sidebar", {}),
    deps.call("trashList", {}),
  ]);
  const empty = sidebar.docs.length === 0 && trash.trashed.length === 0;
  const folder = deps.folder();
  const question = reinstallQuestion(found, empty, folder, deps.day);
  deps.log("reinstall_offered", { files: found.files.length });
  if (!(await deps.ask(question))) {
    deps.decline(found.libraries);
    deps.log("reinstall_declined");
    return false;
  }
  const report = await deps.restore(found.files);
  // Restored, and already here: either way the old copies are adopted.
  deps.adopt([...report.restoredPaths, ...report.presentPaths]);
  // Files that couldn't be read aren't offered at every launch.
  deps.decline(found.libraries);
  const when = found.at === null ? null : deps.day(found.at);
  const from = when ? `the ${when} backup` : "your backup";
  if (report.failed.length === 0) {
    const present = report.existing + report.inTrash;
    deps.notice(
      report.restored > 0
        ? `Restored ${documents(report.restored)} from ${from}.`
        : present === 1
          ? "This document is already in your library, so nothing was restored."
          : "These documents are already in your library, so nothing was restored.",
    );
    return true;
  }
  const total = report.restored + report.failed.length;
  await deps.partlyFailed(
    `${report.restored} of ${documents(total)} were restored.`,
    `${report.failed.length === 1 ? "1 backup file" : `${report.failed.length} backup files`} couldn't be read. ${report.failed.length === 1 ? "It's" : "They're"} still in ${folder}.`,
  );
  return true;
}
