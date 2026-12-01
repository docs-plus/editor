/**
 * The desktop file-operations port (P2.8b): what the window shell needs
 * from main for import, export, daily copies and Show in Finder. Types
 * only. Paths never appear: an import job lists base names, an export
 * answers with an opaque token. The packaged app's implementation is
 * `lib/platform/desktop/ipc-files.ts`; a failure rejects with an error
 * whose `code` is the IPC error code.
 */
import type {
  CallArgs,
  CallResult,
  ImportJob,
  ImportJobFile,
  ImportSourceMatch,
} from "@/desktop/shared/ipc-contract";

export type { ImportJob, ImportJobFile, ImportSourceMatch };

export type ImportCommit = Omit<CallArgs<"import.commit">, "jobId" | "index">;
export type ImportCommitResult = CallResult<"import.commit">;
export type ExportRequest = CallArgs<"dialog.export">;
export type ExportResult = CallResult<"dialog.export">;

export interface DesktopFiles {
  /** The native open dialog; null when cancelled. */
  pickImport(): Promise<ImportJob | null>;
  /** File › Import Folder… (IM2): a folder picker; null when cancelled. */
  pickImportFolder(): Promise<ImportJob | null>;
  read(jobId: string, index: number): Promise<Uint8Array>;
  commit(
    jobId: string,
    index: number,
    doc: ImportCommit,
  ): Promise<ImportCommitResult>;
  /** Live documents imported before from files with these hashes (IM1). */
  findSources(hashes: readonly string[]): Promise<ImportSourceMatch[]>;
  /** Days with a daily copy, newest first. */
  listDays(): Promise<string[]>;
  readDay(date: string, docId: string): Promise<Uint8Array>;
  exportFile(request: ExportRequest): Promise<ExportResult>;
  /** Show in Finder: the library folder, or an export by its token. */
  reveal(target: { library: true } | { token: string }): Promise<boolean>;
  /** Import jobs from files opened with the app (Open With, argv); taken once. */
  takeOffered(): Promise<ImportJob[]>;
  /** Main has new offered jobs. */
  onImportRequested(listener: () => void): () => void;
}
