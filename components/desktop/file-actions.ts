/**
 * The desktop window's file operations (P2.8b), as plain async functions
 * over the `DesktopFiles` port. A lazy chunk: the shell `import()`s it on
 * the first Import, Export or Daily Snapshots, so the Markdown parser and
 * the headless schema never load with the window.
 *
 * - **Import** runs the import engine (`desktop-import.tsx`, IM1): the
 *   killable worker converts, main and the storage worker re-check.
 * - **Export** encodes from the open document through ProseMirror JSON
 *   into a fresh Y.Doc (SEC-001: never `stateOf`, so deleted text and
 *   other roots stay behind); main adds the `.tinydoc` header.
 * - **Daily snapshots** read one document from each day's copy, read-only.
 */
import type { JSONContent } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import * as Y from "yjs";

import {
  getHeadlessSchema,
  jsonToYDoc,
  yDocToJSON,
} from "@/lib/headless/headless-schema";
import { exportMarkdown } from "@/lib/headless/markdown-export";
import type { DesktopFiles } from "@/lib/platform/desktop-files";

export { dayLabel, revealLabel } from "./file-words";

/** A document's content as a fresh state: its ProseMirror reading only. */
export function freshState(doc: Y.Doc): Uint8Array {
  const fresh = jsonToYDoc(yDocToJSON(doc));
  try {
    return Y.encodeStateAsUpdate(fresh);
  } finally {
    fresh.destroy();
  }
}

export type ExportMeta = {
  title: string;
  tags: readonly string[];
  createdAt: number | null;
  modifiedAt: number | null;
};

/** The bytes and name `dialog.export` takes for a document. */
export function exportRequest(
  docId: string,
  doc: Y.Doc,
  format: "md" | "tinydoc",
  meta: ExportMeta,
) {
  if (format === "md") {
    const markdown = exportMarkdown(doc, {
      tags: meta.tags,
      createdAt: meta.createdAt,
      modifiedAt: meta.modifiedAt,
    });
    return {
      name: meta.title,
      format,
      data: new TextEncoder().encode(markdown),
    } as const;
  }
  return { name: meta.title, format, data: freshState(doc), docId } as const;
}

export type SnapshotDay = {
  date: string;
  /** Null: the document didn't exist yet that day. */
  json: JSONContent | null;
  /** The same content as the next newer day. */
  unchanged: boolean;
};

/**
 * One document in each daily copy, newest first. A day whose copy can't
 * be read for this document (`not_found`) predates it.
 */
export async function loadSnapshotDays(
  files: DesktopFiles,
  docId: string,
): Promise<SnapshotDay[]> {
  const days = await files.listDays();
  const out: SnapshotDay[] = [];
  let newer: string | null = null;
  for (const date of days) {
    let json: JSONContent | null = null;
    try {
      const state = await files.readDay(date, docId);
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, state);
        json = yDocToJSON(doc);
      } finally {
        doc.destroy();
      }
    } catch {
      json = null;
    }
    const key = json ? JSON.stringify(json) : null;
    out.push({ date, json, unchanged: key !== null && key === newer });
    newer = key;
  }
  return out;
}

/** Media a read-only preview never loads (no request leaves the app). */
const REMOTE = "img, iframe, video, audio, embed, object, source";

/**
 * Renders `json` into `container` as static, inert HTML through the
 * schema's own `toDOM` (no `innerHTML`). Links lose their `href`, and
 * images, embeds and frames become a text placeholder.
 */
export function renderPreview(json: JSONContent, container: HTMLElement) {
  const schema = getHeadlessSchema();
  const node = schema.nodeFromJSON(json);
  const fragment = DOMSerializer.fromSchema(schema).serializeFragment(
    node.content,
    { document: container.ownerDocument },
  );
  for (const element of fragment.querySelectorAll(REMOTE)) {
    const placeholder = container.ownerDocument.createElement("span");
    placeholder.className = "dk-snap-media";
    const alt = element.getAttribute("alt");
    placeholder.textContent =
      element.tagName === "IMG"
        ? alt
          ? `[Image: ${alt}]`
          : "[Image]"
        : "[Embedded media]";
    element.replaceWith(placeholder);
  }
  for (const element of fragment.querySelectorAll("[href], [src], [srcset]")) {
    element.removeAttribute("href");
    element.removeAttribute("src");
    element.removeAttribute("srcset");
  }
  for (const element of fragment.querySelectorAll("[contenteditable]"))
    element.removeAttribute("contenteditable");
  container.replaceChildren(fragment);
}
