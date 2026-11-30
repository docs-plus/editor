/**
 * Export all… (P2.9b follow-up; UX §5.4 "Export All", §3.4 spinners;
 * plan §5.2 "Moving to a new computer"): every document in the library
 * (not the Trash) as a `.md` and a `.tinydoc`, with images once in
 * `assets/`, into a new "TinyDocy Export 15 Nov" folder inside the folder
 * the person picked in main's own dialog.
 *
 * - **Off the UI thread:** the Markdown is made in the backup thread (its
 *   own instance, so cancelling never stops the mirror), and files are
 *   written with async I/O; main's event loop only hands bytes along.
 * - **Cancellable:** `cancel()` stops between documents and terminates the
 *   thread at once; what was written stays, and the result says how many.
 * - **Never overwrites:** the export folder is new (a unique name), and
 *   names inside it are unique per export (`exportStem`).
 *
 * One export at a time. Electron-free.
 */
import type { StorageCall } from "../doc-handlers";
import {
  type BackupFs,
  type FolderProblem,
  folderProblemOf,
  writeDocFiles,
} from "./doc-files";
import { childPath, exportFolderName, exportStem } from "./names";

export type ExportOutcome = "done" | "cancelled" | "failed";

export type ExportState = {
  running: boolean;
  done: number;
  total: number;
  /** The export folder (absolute), once made. */
  folder: string | null;
  result: {
    outcome: ExportOutcome;
    exported: number;
    total: number;
    /** Documents whose Markdown couldn't be made (their `.tinydoc` was). */
    markdownFailed: number;
    problem: FolderProblem | "unavailable" | null;
  } | null;
};

export type ExportAllDeps = {
  call: StorageCall;
  fs: BackupFs;
  render: (input: {
    state: Uint8Array;
    tags: readonly string[];
    createdAt: number;
    modifiedAt: number;
  }) => Promise<string>;
  /** Terminates the export's Markdown thread (cancel, quit). */
  stopRender: () => void;
  now: () => number;
  log: (event: string, fields?: Record<string, string | number>) => void;
};

export type ExportAll = ReturnType<typeof createExportAll>;

export function createExportAll(deps: ExportAllDeps) {
  let state: ExportState = {
    running: false,
    done: 0,
    total: 0,
    folder: null,
    result: null,
  };
  let cancelled = false;

  const run = async (parent: string): Promise<void> => {
    let exported = 0;
    let markdownFailed = 0;
    const finish = (
      outcome: ExportOutcome,
      problem: FolderProblem | "unavailable" | null = null,
    ) => {
      // The thread goes before the next export can start one of its own.
      deps.stopRender();
      state = {
        ...state,
        running: false,
        result: {
          outcome,
          exported,
          total: state.total,
          markdownFailed,
          problem,
        },
      };
      deps.log("export_all", { outcome, exported, total: state.total });
    };
    try {
      const sidebar = await deps.call("sidebar", {});
      const tagNames = new Map(sidebar.tags.map((tag) => [tag.id, tag.name]));
      const docs = sidebar.docs;
      const folder = childPath(
        parent,
        exportFolderName(deps.now(), await deps.fs.list(parent)),
      );
      await deps.fs.mkdir(folder);
      state = { ...state, total: docs.length, folder };
      const taken = new Set<string>();
      const assets = new Map<string, string>();
      for (const doc of docs) {
        if (cancelled) return finish("cancelled");
        let stateBytes: Uint8Array;
        let identity: { lineage: string; schema: number };
        try {
          [stateBytes, identity] = await Promise.all([
            deps.call("stateOf", { docId: doc.id }),
            deps.call("docIdentity", { docId: doc.id }),
          ]);
        } catch {
          // Deleted while the export ran: nothing to export.
          state = { ...state, done: state.done + 1 };
          continue;
        }
        let markdown: string | null = null;
        try {
          markdown = await deps.render({
            state: stateBytes,
            tags: doc.tagIds.flatMap((id) => tagNames.get(id) ?? []),
            createdAt: doc.createdAt,
            modifiedAt: doc.modifiedAt,
          });
        } catch {
          if (cancelled) return finish("cancelled");
          markdownFailed += 1;
        }
        await writeDocFiles(
          deps.fs,
          folder,
          exportStem(doc.title, taken),
          { state: stateBytes, ...identity, markdown },
          deps.now(),
          assets,
          (hex) => deps.call("readAsset", { hex }),
        );
        exported += 1;
        state = { ...state, done: state.done + 1 };
      }
      finish("done");
    } catch (error) {
      finish("failed", folderProblemOf(error) ?? "unavailable");
    }
  };

  return {
    /** Starts an export into a new folder inside `parent`; false if one runs. */
    start(parent: string): boolean {
      if (state.running) return false;
      cancelled = false;
      state = { running: true, done: 0, total: 0, folder: null, result: null };
      void run(parent);
      return true;
    },

    /** Stops the running export between documents; written files stay. */
    cancel(): void {
      if (!state.running) return;
      cancelled = true;
      deps.stopRender();
    },

    status(): ExportState {
      return state;
    },
  };
}
