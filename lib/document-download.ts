import type { Editor } from "@tiptap/core";
import * as Y from "yjs";

import { announce } from "@/lib/announce";
import type { AssetScope } from "@/lib/assets/asset-resolver";
import { sha256Hex } from "@/lib/assets/hash";
import type { AssetMime } from "@/lib/assets/limits";
import { checkImageBytes } from "@/lib/assets/sniff";
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { liveMarkdown } from "@/lib/download/live-markdown";
import { imageDataUrl } from "@/lib/export/export-images";
import { fileName } from "@/lib/filenames";
import { documentTitle } from "@/lib/headless/document-text";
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
const ASSET_REF_IN_TEXT = /asset:sha256-([0-9a-f]{64})(?![A-Za-z0-9_-])/g;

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

export type DownloadImages = {
  found: TinydocAssetInput[];
  /** Refs the store no longer has: left as they are (missing). */
  missing: number;
};

/**
 * The images `refs` names, in that order, read from the store and checked
 * (type and digest) as an import will check them.
 */
export async function downloadImages(
  refs: readonly string[],
  scope: AssetScope,
): Promise<DownloadImages> {
  const found: TinydocAssetInput[] = [];
  let missing = 0;
  for (const hexId of refs) {
    const blob = await scope.store.get(hexId).catch(() => null);
    const bytes = blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    const check = bytes ? checkImageBytes(bytes) : null;
    if (bytes && check?.ok && (await sha256Hex(bytes)) === hexId)
      found.push({ hex: hexId, mime: check.mime, bytes });
    else missing += 1;
  }
  return { found, missing };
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
 * (`lib/filenames.ts`). The `.tinydoc` is the shared `TINYDOC2` codec
 * (`lib/tinydoc/format.ts`, seam S8) around the whole Yjs state, with a
 * new lineage (the sandbox has none; an import is a copy, web library
 * §5.2), and `images` as its assets. The `.md` is P2.8a's Markdown export
 * with its front matter, each image a data URL.
 */
export function documentFile(
  editor: Editor,
  kind: DownloadKind,
  images: readonly TinydocAssetInput[] = [],
): DocumentFile | null {
  const name = fileName(documentTitle(editor.state.doc), { extension: kind });
  if (kind === "md") {
    const markdown = liveMarkdown(editor);
    if (markdown === null) return null;
    const urls = new Map(
      images.map((image) => [
        image.hex,
        imageDataUrl(image.bytes, image.mime as AssetMime),
      ]),
    );
    const inline =
      urls.size === 0
        ? markdown
        : markdown.replace(
            ASSET_REF_IN_TEXT,
            (ref, digest: string) => urls.get(digest) ?? ref,
          );
    return {
      name,
      blob: new Blob([inline], { type: "text/markdown;charset=utf-8" }),
    };
  }
  const ydoc = boundDoc(editor);
  if (!ydoc) return null;
  const bytes = encodeTinydoc({
    lineage: newLineage(),
    state: Y.encodeStateAsUpdate(ydoc),
    schema: DOC_SCHEMA,
    // As the desktop export writes it.
    savedAt: Date.now(),
    assets: images,
  });
  return {
    name,
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>], {
      type: "application/octet-stream",
    }),
  };
}

/** Saves `file` through the browser's own download. */
function save(file: DocumentFile): void {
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

function saved(file: DocumentFile, missing: number): void {
  save(file);
  announce(
    missing === 0
      ? `Downloaded “${file.name}”.`
      : missing === 1
        ? `Downloaded “${file.name}”. One image couldn't be found and isn't in the copy.`
        : `Downloaded “${file.name}”. ${missing} images couldn't be found and aren't in the copy.`,
    { done: true },
  );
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
  const refs = scope ? imageRefs(editor) : [];
  if (scope && refs.length > 0) {
    void downloadImages(refs, scope)
      .then(({ found, missing }) => {
        const file = documentFile(editor, kind, found);
        if (!file) throw new Error("No file");
        saved(file, missing);
      })
      .catch(() => failed(editor, kind));
    return true;
  }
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
