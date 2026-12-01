import type { Editor, JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { announce } from "@/lib/announce";
import type { AssetScope } from "@/lib/assets/asset-resolver";
import { sha256Hex } from "@/lib/assets/hash";
import type { AssetMime } from "@/lib/assets/limits";
import { checkImageBytes } from "@/lib/assets/sniff";
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { liveMarkdown } from "@/lib/download/live-markdown";
import {
  exportImageFileName,
  imageDataUrl,
  imageFolderName,
  relativeImageLink,
} from "@/lib/export/export-images";
import { fileName } from "@/lib/filenames";
import { documentTitle } from "@/lib/headless/document-text";
import { t } from "@/lib/i18n/t-core";
import { encodeTinydoc, type TinydocAssetInput } from "@/lib/tinydoc/format";

/*
 * Web Download (P2.10, local-first design): the open document as a
 * `.tinydoc` or `.md`, made in the browser with no server request, the
 * main offline way into the library (web library §5.2). A lazy chunk,
 * loaded by ⋯ › Document › Download, the palette and the phone sheet, and
 * prefetched when ⋯ or the sheet opens, so it works offline. It shares no
 * module with the editor's chunk group: `yjs` is the app shell's, and the
 * Markdown comes from the open editor (`live-markdown.ts`). The desktop
 * app has no Download: its session refuses downloads until managed export
 * (P2.8) owns them.
 */

export type DownloadKind = "tinydoc" | "md";

export interface DocumentFile {
  name: string;
  blob: Blob;
}

/**
 * The Y.Doc the editor is bound to (the collaboration extension's
 * `document` option), or null. Read from the options, so this chunk
 * needn't import the sync plugin.
 */
function boundDoc(editor: Editor): Y.Doc | null {
  for (const extension of editor.extensionManager.extensions) {
    const document = (extension.options as { document?: unknown } | undefined)
      ?.document;
    if (document instanceof Y.Doc) return document;
  }
  return null;
}

/**
 * The document's image store scope, from the media kit's `assets` option
 * (`asset-kit.ts`), or null in the sandbox. Read from the options, so this
 * chunk needn't import the kit.
 */
function assetScope(editor: Editor): AssetScope | null {
  for (const extension of editor.extensionManager.extensions) {
    const get = (extension.options as { assets?: unknown } | undefined)?.assets;
    if (typeof get !== "function") continue;
    const scope = (get as () => AssetScope | null)();
    if (scope?.store) return scope;
  }
  return null;
}

/**
 * `asset:sha256-<hex>`. Spelled out here, not imported from
 * `lib/assets/asset-ref.ts`: the editor chunk holds that module, and a lazy
 * chunk sharing a module with it splits the editor group.
 */
const ASSET_SRC = /^asset:sha256-([0-9a-f]{64})$/;

/** Each digest an image of the open document refers to, once, in order. */
export function imageRefs(editor: Editor): string[] {
  const seen = new Set<string>();
  editor.state.doc.descendants((node) => {
    if (node.type.name !== "image") return;
    const match = ASSET_SRC.exec(String(node.attrs.src ?? ""));
    if (match) seen.add(match[1]);
  });
  return [...seen];
}

/**
 * A Download with its images is at most this (the document plus every
 * image): the import cap, so every Download can be imported again.
 */
export const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

export type TooLarge = { bytes: number; limit: number };

/**
 * First pass: each image's size, read one at a time and dropped at once,
 * so the total is known before anything is kept. A missing image counts 0.
 */
export async function measureImages(
  refs: readonly string[],
  scope: AssetScope,
): Promise<number> {
  let bytes = 0;
  for (const hexId of refs) {
    const blob = await scope.store.get(hexId).catch(() => null);
    bytes += blob?.size ?? 0;
  }
  return bytes;
}

/** One image, read now and checked (type and digest) as an import will. */
async function readImage(
  scope: AssetScope,
  hexId: string,
): Promise<TinydocAssetInput | null> {
  const blob = await scope.store.get(hexId).catch(() => null);
  if (!blob) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const check = checkImageBytes(bytes);
  if (!check.ok || (await sha256Hex(bytes)) !== hexId) return null;
  return { hex: hexId, mime: check.mime, bytes };
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * A random v4 UUID. `crypto.randomUUID` exists only in secure contexts
 * (HTTPS, localhost); `getRandomValues` exists everywhere.
 */
export function newLineage(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const id = hex(bytes);
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

/**
 * The file for `kind`, named from the title by the shared filename rule
 * (`lib/filenames.ts`), without stored images (the sandbox's inline images
 * are in the document itself). The `.tinydoc` is the shared `TINYDOC2`
 * codec (`lib/tinydoc/format.ts`, seam S8) around the whole Yjs state,
 * with a new lineage (the sandbox has none; an import is a copy, web
 * library §5.2). The `.md` is P2.8a's Markdown export with front matter.
 */
export function documentFile(
  editor: Editor,
  kind: DownloadKind,
): DocumentFile | null {
  const name = fileName(documentTitle(editor.state.doc), { extension: kind });
  if (kind === "md") {
    const markdown = liveMarkdown(editor);
    return markdown === null ? null : markdownFile(name, markdown);
  }
  const ydoc = boundDoc(editor);
  return ydoc ? tinydocFile(name, ydoc, []) : null;
}

function markdownFile(name: string, markdown: string): DocumentFile {
  return {
    name,
    blob: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
  };
}

function tinydocFile(
  name: string,
  ydoc: Y.Doc,
  assets: readonly TinydocAssetInput[],
): DocumentFile {
  const bytes = encodeTinydoc({
    lineage: newLineage(),
    state: Y.encodeStateAsUpdate(ydoc),
    schema: DOC_SCHEMA,
    // As the desktop export writes it.
    savedAt: Date.now(),
    assets,
  });
  return {
    name,
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>], {
      type: "application/octet-stream",
    }),
  };
}

/** The document with each image in `links` pointing at its new address. */
function withImageLinks(editor: Editor, links: ReadonlyMap<string, string>) {
  const visit = (node: JSONContent): JSONContent => {
    let next = node;
    if (node.type === "image") {
      const digest = ASSET_SRC.exec(String(node.attrs?.src ?? ""))?.[1];
      const link = digest ? links.get(digest) : undefined;
      if (link) next = { ...node, attrs: { ...node.attrs, src: link } };
    }
    return next.content ? { ...next, content: next.content.map(visit) } : next;
  };
  return editor.schema.nodeFromJSON(
    visit(editor.state.doc.toJSON() as JSONContent),
  );
}

export type ImagesDownload =
  | { file: DocumentFile; missing: number }
  | { tooLarge: TooLarge };

/**
 * A web library document's Download with its stored images (P2.10+). The
 * total is measured first ({@link measureImages}); over
 * {@link MAX_DOWNLOAD_BYTES} nothing is kept and the size comes back.
 * Then the images are read one at a time:
 * - `.tinydoc`: each becomes a `TINYDOC2` asset;
 * - `.md`: a `.zip` holding `<name>.md` and `<name>-images/<n>-<hex8>.<ext>`
 *   (the desktop export's layout), each image streamed into the archive as
 *   it is read; the `.md`'s links are set on the document, never by
 *   rewriting its text, so a ref quoted in code stays as written. With no
 *   image found, a plain `.md` (its refs kept, shown as missing).
 */
export async function documentFileWithImages(
  editor: Editor,
  kind: DownloadKind,
  refs: readonly string[],
  scope: AssetScope,
): Promise<ImagesDownload | null> {
  const title = documentTitle(editor.state.doc);
  const ydoc = boundDoc(editor);
  const markdown = kind === "md" ? liveMarkdown(editor) : null;
  if (kind === "md" ? markdown === null : !ydoc) return null;
  const own =
    kind === "md"
      ? new TextEncoder().encode(markdown ?? "").byteLength
      : Y.encodeStateAsUpdate(ydoc as Y.Doc).byteLength;
  const bytes = own + (await measureImages(refs, scope));
  if (bytes > MAX_DOWNLOAD_BYTES)
    return { tooLarge: { bytes, limit: MAX_DOWNLOAD_BYTES } };
  let missing = 0;
  if (kind === "tinydoc") {
    const assets: TinydocAssetInput[] = [];
    for (const hexId of refs) {
      const image = await readImage(scope, hexId);
      if (image) assets.push(image);
      else missing += 1;
    }
    const name = fileName(title, { extension: "tinydoc" });
    return { file: tinydocFile(name, ydoc as Y.Doc, assets), missing };
  }
  const mdName = fileName(title, { extension: "md" });
  const folder = imageFolderName(mdName);
  const { createZipWriter, memorySink } = await import("@/lib/archive/zip");
  const sink = memorySink();
  const zip = await createZipWriter(sink);
  const links = new Map<string, string>();
  try {
    for (const hexId of refs) {
      const image = await readImage(scope, hexId);
      if (!image) {
        missing += 1;
        continue;
      }
      const file = exportImageFileName(
        links.size + 1,
        image.hex,
        image.mime as AssetMime,
      );
      // Images are compressed already.
      await zip.add(`${folder}/${file}`, image.bytes, { compress: false });
      links.set(hexId, relativeImageLink(folder, file));
    }
    if (links.size === 0) {
      await zip.abort();
      return { file: markdownFile(mdName, markdown ?? ""), missing };
    }
    const linked = liveMarkdown(
      editor,
      { tags: [] },
      withImageLinks(editor, links),
    );
    await zip.add(mdName, new TextEncoder().encode(linked ?? ""));
    await zip.finish();
  } catch (error) {
    await zip.abort().catch(() => undefined);
    throw error;
  }
  return {
    file: {
      name: fileName(title, { extension: "zip" }),
      blob: new Blob(sink.chunks as BlobPart[], { type: "application/zip" }),
    },
    missing,
  };
}

/** What Send a copy can make (phones and tablets §3.5, M24). */
export type CopyKind = DownloadKind | "html";

/**
 * The open document as a page that opens anywhere: its own markup
 * (`editor.getHTML()`, the editor's schema, as Markdown uses the editor's
 * serializer) in P2.8+'s inert export page (`html-page.ts`, loaded here
 * lazily and holding no schema, so this chunk never splits the editor's
 * group), each stored image inlined as a data URL, which the page's own
 * policy allows. Measured against the Download cap first; an image the
 * store no longer has keeps its `asset:` ref and counts as missing.
 */
async function htmlFileWithImages(
  editor: Editor,
  refs: readonly string[],
  scope: AssetScope | null,
): Promise<ImagesDownload> {
  const title = documentTitle(editor.state.doc);
  const images = new Map<string, string>();
  let missing = 0;
  if (scope && refs.length > 0) {
    const bytes = await measureImages(refs, scope);
    if (bytes > MAX_DOWNLOAD_BYTES)
      return { tooLarge: { bytes, limit: MAX_DOWNLOAD_BYTES } };
    for (const hexId of refs) {
      const image = await readImage(scope, hexId);
      if (image)
        images.set(
          `asset:sha256-${hexId}`,
          imageDataUrl(image.bytes, image.mime as AssetMime),
        );
      else missing += 1;
    }
  }
  const { markupToHtmlPage } = await import("@/lib/export/html-page");
  const page = markupToHtmlPage(editor.getHTML(), title, images);
  return {
    file: {
      name: fileName(title, { extension: "html" }),
      blob: new Blob([page], { type: "text/html" }),
    },
    missing,
  };
}

/**
 * The open document as `kind`, with its stored images where it has any:
 * the one path Download and Send a copy share (M24). Null when the file
 * can't be made; `tooLarge` past {@link MAX_DOWNLOAD_BYTES}.
 */
export async function documentCopy(
  editor: Editor,
  kind: CopyKind,
): Promise<ImagesDownload | null> {
  const scope = assetScope(editor);
  const refs = scope ? imageRefs(editor) : [];
  if (kind === "html") return htmlFileWithImages(editor, refs, scope);
  if (scope && refs.length > 0)
    return documentFileWithImages(editor, kind, refs, scope);
  const file = documentFile(editor, kind);
  return file ? { file, missing: 0 } : null;
}

/** Saves `file` through the browser's own download. */
export function saveDocumentFile(file: DocumentFile): void {
  const url = URL.createObjectURL(file.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  // After the browser has started reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const FAILED = "Couldn’t make the file. Try again.";

/** "82.4 MB": megabytes with one decimal, as the pill shows sizes. */
function megabytesOf(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** The pill after a Download; it names images the store no longer has. */
export function downloadedMessage(name: string, missing: number): string {
  const done = t("menus.download.done", "Downloaded “{name}”.", { name });
  if (missing === 0) return done;
  const note =
    missing === 1
      ? t(
          "menus.download.missingOne",
          "One image couldn't be found and isn't in the copy.",
        )
      : t(
          "menus.download.missingMany",
          "{count} images couldn't be found and aren't in the copy.",
          { count: missing },
        );
  return `${done} ${note}`;
}

/** The pill when a Download would be over the cap with its images. */
export function tooLargeMessage(title: string, size: TooLarge): string {
  return t(
    "menus.download.tooLarge",
    "“{title}” is too large to download with its images: {size}, {over} over the {limit} limit. Remove some images and try again.",
    {
      title: title || "Untitled",
      size: megabytesOf(size.bytes),
      over: megabytesOf(size.bytes - size.limit),
      limit: megabytesOf(size.limit),
    },
  );
}

function saved(file: DocumentFile, missing: number): void {
  saveDocumentFile(file);
  announce(downloadedMessage(file.name, missing), { done: true });
}

function failed(editor: Editor, kind: DownloadKind): false {
  announce(FAILED, {
    action: { label: "Retry", run: () => downloadDocument(editor, kind) },
  });
  return false;
}

/**
 * Downloads the open document as `kind` and says so on the status pill.
 * Returns whether a file is being made. A document with stored images
 * (the web library) reads them first, so its file is saved a moment later;
 * any other is saved at once, inside the click.
 */
export function downloadDocument(editor: Editor, kind: DownloadKind): boolean {
  const scope = assetScope(editor);
  if (scope && imageRefs(editor).length > 0) {
    void documentCopy(editor, kind)
      .then((made) => {
        if (!made) throw new Error("No file");
        if ("tooLarge" in made)
          announce(
            tooLargeMessage(documentTitle(editor.state.doc), made.tooLarge),
          );
        else saved(made.file, made.missing);
      })
      .catch(() => failed(editor, kind));
    return true;
  }
  // No stored images: made and saved at once, inside the click (the
  // sandbox), through the same path.
  let file: DocumentFile | null = null;
  try {
    file = documentFile(editor, kind);
  } catch {
    file = null;
  }
  if (!file) return failed(editor, kind);
  saved(file, 0);
  return true;
}
