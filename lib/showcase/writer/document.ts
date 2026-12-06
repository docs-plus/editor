/**
 * A showcase document as the sandbox stores it: the ProseMirror JSON in
 * the editor's Yjs fragment (`default`), written the way y-tiptap writes
 * it, and nothing the sandbox's Hocus would refuse.
 */
import type { JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import {
  DOCUMENT_FRAGMENT,
  jsonToYDoc,
  proseMirrorFromJSON,
  yDocToJSON,
} from "@/lib/headless/headless-schema";
import { isAllowedMarkKey, isAllowedNodeName } from "@/lib/schema-names";
import { isWebLink } from "@/lib/web-link";

/** The origin of the seed's content transaction. */
export const SEED_ORIGIN = "tinydocy-showcase-seed";

/**
 * Why the sandbox would refuse `node` or show it wrong: names its Hocus
 * doesn't allow (`schema_rejected`), a title that isn't the first heading,
 * links that aren't web links. Empty when it fits.
 */
export function sandboxProblems(
  slug: string,
  title: string,
  node: PMNode,
): string[] {
  const problems: string[] = [];
  const first = node.firstChild;
  if (first?.type.name !== "heading")
    problems.push(`${slug}: the first block must be the title heading`);
  else if (first.textContent !== title)
    problems.push(
      `${slug}: the title heading reads ${JSON.stringify(first.textContent)}, the tab title ${JSON.stringify(title)}`,
    );
  const names = new Set<string>();
  node.descendants((child) => {
    if (!child.isText && !isAllowedNodeName(child.type.name))
      names.add(child.type.name);
    for (const mark of child.marks) {
      if (!isAllowedMarkKey(mark.type.name)) names.add(mark.type.name);
      const href = mark.attrs.href;
      if (mark.type.name === "hyperlink" && !isWebLink(String(href ?? "")))
        problems.push(
          `${slug}: link ${JSON.stringify(href)} is not a web link the sandbox opens`,
        );
    }
  });
  for (const name of names)
    problems.push(`${slug}: the sandbox doesn't take "${name}" nodes or marks`);
  return problems;
}

/**
 * `json` validated against the editor's schema, and the JSON the sandbox
 * reads back once it is stored (adjacent text runs merged, defaults
 * filled): what verification compares with.
 */
export function prepareDocument(json: JSONContent): {
  node: PMNode;
  canonical: JSONContent;
  bytes: number;
} {
  const node = proseMirrorFromJSON(json);
  const ydoc = jsonToYDoc(json);
  try {
    return {
      node,
      canonical: yDocToJSON(ydoc),
      bytes: Y.encodeStateAsUpdate(ydoc).byteLength,
    };
  } finally {
    ydoc.destroy();
  }
}

/**
 * Makes `ydoc`'s editor fragment hold exactly `node`, in one transaction,
 * as an edit of what is there (y-tiptap's `updateYFragment`): blocks that
 * already match are kept, the rest are replaced, nothing is appended. A
 * re-run with the same content changes nothing. Returns the size of the
 * update it produced (0 when nothing changed).
 */
export function replaceDocumentContent(ydoc: Y.Doc, node: PMNode): number {
  let bytes = 0;
  const onUpdate = (update: Uint8Array) => {
    bytes += update.byteLength;
  };
  ydoc.on("update", onUpdate);
  try {
    ydoc.transact(() => {
      prosemirrorToYXmlFragment(node, ydoc.getXmlFragment(DOCUMENT_FRAGMENT));
    }, SEED_ORIGIN);
  } finally {
    ydoc.off("update", onUpdate);
  }
  return bytes;
}
