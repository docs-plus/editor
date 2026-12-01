/**
 * The last step of an import (IM1; onboarding design §4.6), in the import
 * worker: the finished JSON (HTML spliced and images resolved on the
 * window's thread) becomes a document state. Pre-pass sentinels become
 * marks, addresses are filtered, headings get ids, and a fresh Y.Doc is
 * encoded, off the window's thread like single-file import (review of
 * #359: building a large Y.Doc on the window's thread froze it).
 */
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { cleanText } from "@/lib/clean-text";
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { jsonToYDoc } from "@/lib/headless/headless-schema";

import { applyImportMarks } from "./markdown-prepass";
import { assignHeadingIds, filterAddresses } from "./single-file";

/** A stored document's most bytes (the import guard's cap). */
export const MAX_ENCODED_STATE_BYTES = 64 * 1024 * 1024;

export type EncodedDocument = {
  title: string;
  state: Uint8Array;
  schema: number;
  removedLinks: number;
  removedMedia: number;
};

export type EncodeResult =
  | { ok: true; doc: EncodedDocument }
  | { ok: false; failure: "corrupt" | "too_large" };

function titleOf(doc: JSONContent): string {
  const first = doc.content?.[0];
  if (first?.type !== "heading") return "";
  return cleanText(
    (first.content ?? [])
      .map((child) => (child.type === "hardBreak" ? " " : (child.text ?? "")))
      .join(""),
  );
}

/** `title` is the draft's; empty means "the first heading's text". */
export function encodeDraftJson(
  json: JSONContent,
  title: string,
): EncodeResult {
  let ydoc: Y.Doc;
  let doc: JSONContent;
  let filtered: ReturnType<typeof filterAddresses>;
  try {
    filtered = filterAddresses(applyImportMarks(json));
    doc = assignHeadingIds(filtered.doc);
    ydoc = jsonToYDoc(doc);
  } catch {
    return { ok: false, failure: "corrupt" };
  }
  try {
    const state = Y.encodeStateAsUpdate(ydoc);
    if (state.byteLength > MAX_ENCODED_STATE_BYTES)
      return { ok: false, failure: "too_large" };
    return {
      ok: true,
      doc: {
        title: title || titleOf(doc),
        state,
        schema: DOC_SCHEMA,
        removedLinks: filtered.removedLinks,
        removedMedia: filtered.removedMedia,
      },
    };
  } finally {
    ydoc.destroy();
  }
}
