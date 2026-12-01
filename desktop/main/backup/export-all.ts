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

import type { RenderedMarkdown } from "../../backup-thread/protocol";
import type { StorageCall } from "../doc-handlers";
import {
  type BackupFs,
  type FolderProblem,
  folderProblemOf,
  fsCode,
  writeDocFiles,
} from "./doc-files";
import { childPath, exportFolderName, exportStem } from "./names";

export type ExportOutcome = "done" | "cancelled" | "failed";

export type ExportState = {
  /** Which export this is (a new one each start), so a follower can stop. */
  id: number;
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
    /** Documents whose files couldn't be written (the export went on). */
    failed: number;
    /** Documents deleted while the export ran (nothing to export). */
    skipped: number;
    problem: FolderProblem | "unavailable" | null;
  } | null;
};

/** How many names to try for a new export folder before giving up. */
const MAX_FOLDER_TRIES = 50;

export type ExportAllDeps = {
  call: StorageCall;
  fs: BackupFs;
  render: (input: {
    state: Uint8Array;
    tags: readonly string[];
    createdAt: number;
    modifiedAt: number;
  }) => Promise<RenderedMarkdown>;
  /** Terminates the export's Markdown thread (cancel, quit). */
  stopRender: () => void;
  now: () => number;
  log: (event: string, fields?: Record<string, string | number>) => void;
};

export type ExportAll = ReturnType<typeof createExportAll>;

export function createExportAll(deps: ExportAllDeps) {
  let state: ExportState = {
    id: 0,
    running: false,
    done: 0,
    total: 0,
    folder: null,
    result: null,
  };
  let cancelled = false;

  /**
   * A new folder inside `parent`, made without `recursive`, so an existing
   * one (even one made between the listing and now) is never written into:
   * EEXIST tries the next name.
   */
  const newFolder = async (parent: string): Promise<string> => {
    const taken = await deps.fs.list(parent);
    for (let i = 0; i < MAX_FOLDER_TRIES; i += 1) {
      const folder = childPath(parent, exportFolderName(deps.now(), taken));
      try {
        await deps.fs.makeDir(folder);
        return folder;
      } catch (error) {
        if (fsCode(error) !== "EEXIST") throw error;
        taken.push(folder.slice(parent.length + 1));
      }
    }
    throw Object.assign(new Error("no free export folder name"), {
      code: "EEXIST",
    });
  };

  const run = async (parent: string): Promise<void> => {
    let exported = 0;
    let markdownFailed = 0;
    let failed = 0;
    let skipped = 0;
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
          failed,
          skipped,
          problem,
        },
      };
      deps.log("export_all", {
        outcome,
        exported,
        failed,
        skipped,
        total: state.total,
      });
    };
    const step = () => {
      state = { ...state, done: state.done + 1 };
    };
    try {
      const sidebar = await deps.call("sidebar", {});
      const tagNames = new Map(sidebar.tags.map((tag) => [tag.id, tag.name]));
      const docs = sidebar.docs;
      // Cancelled before anything was written: no empty folder is left.
      if (cancelled) return finish("cancelled");
      const folder = await newFolder(parent);
      // Cancelled while the folder was being made: it is still empty.
      if (cancelled) {
        await deps.fs.removeEmptyDir(folder).catch(() => undefined);
        return finish("cancelled");
      }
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
        } catch (error) {
          // Deleted while the export ran: nothing to export. Any other
          // storage failure ends the export (it would fail for every one).
          if (fsCode(error) !== "not_found") throw error;
          skipped += 1;
          step();
          continue;
        }
        if (cancelled) return finish("cancelled");
        let rendered: RenderedMarkdown = { markdown: null, hexes: [] };
        try {
          rendered = await deps.render({
            state: stateBytes,
            tags: doc.tagIds.flatMap((id) => tagNames.get(id) ?? []),
            createdAt: doc.createdAt,
            modifiedAt: doc.modifiedAt,
          });
        } catch {
          // A cancel stopped the thread mid-document.
          if (cancelled) return finish("cancelled");
        }
        if (rendered.markdown === null) markdownFailed += 1;
        if (cancelled) return finish("cancelled");
        try {
          await writeDocFiles(
            deps.fs,
            folder,
            exportStem(doc.title, taken),
            { state: stateBytes, ...identity, ...rendered },
            deps.now(),
            assets,
            (hex) => deps.call("readAsset", { hex }),
          );
          exported += 1;
        } catch (error) {
          // The folder itself failing ends the export; one file doesn't.
          if (folderProblemOf(error) !== null) throw error;
          failed += 1;
        }
        step();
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
      state = {
        id: state.id + 1,
        running: true,
        done: 0,
        total: 0,
        folder: null,
        result: null,
      };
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
