/**
 * What a host with an image store gives the editor (image store spec §3,
 * §6; P2.6b): the media kit that draws `asset:` images and the upload that
 * stores picked, dropped and pasted files. Desktop passes one built on its
 * `IpcBlobStore` (`components/desktop/desktop-images.ts`); the web library
 * passes one on `IdbBlobStore` (`lib/platform/web/library/web-library-images.ts`, W11). The public sandbox passes none and
 * keeps inline data URLs (I7).
 *
 * Types only, so the sandbox's editor chunk carries none of the image
 * store: the host's own chunk imports the kit and the pipeline.
 */
import type { AnyExtension } from "@tiptap/core";
import type * as Y from "yjs";

export interface ImageStoreHost {
  /**
   * The media kit for `docId` (`AssetHyperMultimediaKit` with that
   * document's scope). Called when the extensions are built, once per
   * document, never per render.
   */
  mediaKit(docId: string): AnyExtension;
  /**
   * Prepares and stores one image file for `docId`; resolves with the
   * node's `src` (`asset:sha256-…`) once the bytes are durable, or rejects
   * with an `Error` whose message is safe to show.
   */
  upload(docId: string, file: File, signal?: AbortSignal): Promise<string>;
  /** Largest file accepted before it is prepared. */
  maxFileBytes: number;
  /** Images per paste, drop or pick. */
  limit: number;
  /** Tells the writer why an image wasn't added (spec §7 copy). */
  onError(error: Error): void;
  /**
   * Moves the document's inline (`data:`) images into the store (§5.5,
   * P2.6c): on idle once the editor is bound, and after edits that add
   * one; only while `canWrite()`. Returns the stop.
   */
  watch(docId: string, doc: Y.Doc, canWrite: () => boolean): () => void;
  /** Remote images and their per-document consent (desktop). */
  remoteImages?: RemoteImagesHost;
}

/**
 * A document's "Load Images" consent (OF2 follow-up; UX §5.3 "Remote
 * images blocked"). The composition root shows the banner; the media kit
 * from `mediaKit` draws each image.
 */
export interface RemoteImagesHost {
  /**
   * Called once the document loaded, before it shows: true when it has
   * remote images that wait for consent, so the banner shows with it.
   */
  blocked(docId: string, doc: Y.Doc): Promise<boolean>;
  /**
   * Load Images: every remote image in the document loads, now and each
   * time it opens. Resolves false when the consent couldn't be saved.
   */
  allowAll(docId: string): Promise<boolean>;
}
