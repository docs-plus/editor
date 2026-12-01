/**
 * `DocVersions`: a document's saved versions (P4.8; details spec §7). The
 * desktop window passes one over IPC (`ipc-versions.ts`); a host without
 * versions passes none and the library offers no Version History…
 *
 * Types and one event name: no runtime imports.
 */

/**
 * The document's ⋯ menu asks the desktop window to open Version History…
 * for the document on screen (a `window` event: the menu chunk imports
 * nothing from the desktop shell).
 */
export const VERSION_HISTORY_EVENT = "tinydocy:version-history";

export type DocVersionKind = "auto" | "labelled" | "pre_wipe";

export interface DocVersion {
  readonly id: number;
  readonly createdAt: number;
  /**
   * `auto`: saved by TinyDocy (before a restore; with Live, before a large
   * batch of someone else's changes). `labelled`: named by the writer.
   * `pre_wipe`: before someone else's change emptied the document.
   */
  readonly kind: DocVersionKind;
  readonly label: string | null;
  readonly sizeBytes: number;
}

export interface DocVersions {
  /** Newest first, without the content. */
  list(docId: string): Promise<DocVersion[]>;
  /** One version's whole document state (a Yjs update). */
  read(docId: string, id: number): Promise<Uint8Array>;
  /**
   * Saves the document's stored state: named (`label`), or an automatic
   * version when `label` is null. An automatic one equal to the newest
   * version isn't stored again; that version's id comes back.
   */
  save(docId: string, label: string | null): Promise<number>;
}
