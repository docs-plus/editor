/**
 * Runs "Link imported notes" (search-linking §4.9, LK5) over the documents
 * of one import: each note's Y.Doc is read with the headless schema,
 * rewritten by `linkImportedNote`, and written back as a forward edit
 * outside undo (its own transaction origin, which no undo manager tracks).
 * One document at a time; a document the caller can't open now (another
 * window holds it, D-A3) is skipped and reported, and templates are never
 * passed in. Writes the `links` rows only through the caller's usual path:
 * the derive queue reads each changed document once it closes.
 *
 * Lands dark: IM1's import report, which offers the action, doesn't exist
 * yet. The caller supplies the notes (from `import_sources`) and the doc
 * access.
 */
import { updateYFragment } from "@tiptap/y-tiptap";
import type * as Y from "yjs";

import {
  DOCUMENT_FRAGMENT,
  proseMirrorFromJSON,
  yDocToJSON,
} from "@/lib/headless/headless-schema";
import {
  emptyCounts,
  type ImportedNote,
  type ImportLinkCounts,
  linkImportedNote,
  NoteMap,
} from "@/lib/links/import-links";

/** The origin of the rewrite's transactions: never an undo step. */
export const LINK_IMPORT_ORIGIN = Symbol("link-imported-notes");

export interface LinkImportAccess {
  /**
   * The note's Y.Doc, open for writing, and its release; null when it
   * can't be opened now (held by another window).
   */
  open(docId: string): Promise<{ ydoc: Y.Doc; release(): void } | null>;
}

export interface LinkImportResult {
  readonly counts: ImportLinkCounts;
  /** Documents that were changed. */
  readonly changed: readonly string[];
  /** Documents that couldn't be opened or read; left as they were. */
  readonly skipped: readonly string[];
}

/** Writes `json` into `ydoc`'s editor fragment, keeping unchanged nodes. */
export function writeJSON(
  ydoc: Y.Doc,
  json: Parameters<typeof proseMirrorFromJSON>[0],
): void {
  const node = proseMirrorFromJSON(json);
  const fragment = ydoc.getXmlFragment(DOCUMENT_FRAGMENT);
  ydoc.transact(() => {
    updateYFragment(ydoc, fragment, node, {
      mapping: new Map(),
      isOMark: new Map(),
    });
  }, LINK_IMPORT_ORIGIN);
}

function addCounts(total: ImportLinkCounts, more: ImportLinkCounts): void {
  for (const key of Object.keys(total) as (keyof ImportLinkCounts)[]) {
    total[key] += more[key];
  }
}

export async function linkImportedNotes(
  notes: readonly ImportedNote[],
  access: LinkImportAccess,
): Promise<LinkImportResult> {
  const map = new NoteMap(notes);
  const counts = emptyCounts();
  const changed: string[] = [];
  const skipped: string[] = [];
  for (const note of notes) {
    const opened = await access.open(note.docId).catch(() => null);
    if (!opened) {
      skipped.push(note.docId);
      continue;
    }
    try {
      // This note's counts join the total only once its write succeeded,
      // so the sheet never counts links in a note the schema refused.
      const result = linkImportedNote(yDocToJSON(opened.ydoc), {
        notes: map,
        self: note,
      });
      if (result.changed) {
        writeJSON(opened.ydoc, result.doc);
        changed.push(note.docId);
      }
      addCounts(counts, result.counts);
    } catch {
      // Content from a newer build, or a rewrite the schema refuses.
      skipped.push(note.docId);
    } finally {
      opened.release();
    }
  }
  return { counts, changed, skipped };
}
