/**
 * Comments in copies (comments design §6.4, C7): Duplicate leaves them
 * out, and Send a copy › TinyDocy document strips them unless the person
 * ticks "Include comments". Markdown never had them.
 *
 * Deleting the keys is not enough: a deleted key's item keeps its key and
 * the root's name in the encoded state. So a copy without comments is a
 * fresh Y.Doc with only the document fragment's children, cloned
 * (`XmlElement.clone()`, verified in §3): no `comments` root and none of
 * the comment text in its bytes.
 *
 * Imports Yjs directly: the storage worker, the desktop export and the web
 * Download use it, never the lazy comments chunk or the editor chunk.
 */
import * as Y from "yjs";

/**
 * `COMMENTS_ROOT` of `model.ts`, not imported: the storage worker compiles
 * without DOM types, and `model.ts` reaches `lib/user-identity.ts` (the
 * copies test pins the two names together).
 */
export const COMMENTS_ROOT_NAME = "comments";
const COMMENTS_ROOT = COMMENTS_ROOT_NAME;

/** The editor's fragment (`Collaboration`'s default `field`). */
const DOCUMENT_FRAGMENT = "default";

/** Open and resolved threads in `doc` (its `t:` keys); 0 without the root. */
export function countThreads(doc: Y.Doc): number {
  if (!doc.share.has(COMMENTS_ROOT)) return 0;
  let map: Y.Map<unknown>;
  try {
    map = doc.getMap(COMMENTS_ROOT);
  } catch {
    // Defined as another type (a damaged document): no threads to count.
    return 0;
  }
  let threads = 0;
  for (const key of map.keys()) if (key.startsWith("t:")) threads += 1;
  return threads;
}

/** {@link countThreads} of a stored state; 0 for one that won't decode. */
export function countThreadsInState(state: Uint8Array): number {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return countThreads(doc);
  } catch {
    return 0;
  } finally {
    doc.destroy();
  }
}

/**
 * Appends a clone of `source`'s document fragment to `target`'s, in one
 * transaction with `origin`: the content as it reads now, without its
 * history (deleted items), its comments or any other shared type. The
 * clones are written under `target`'s own client id.
 */
export function cloneDocumentInto(
  source: Y.Doc,
  target: Y.Doc,
  origin: unknown = null,
): void {
  if (!source.share.has(DOCUMENT_FRAGMENT)) return;
  const children = source
    .getXmlFragment(DOCUMENT_FRAGMENT)
    .toArray()
    // The editor writes elements and text only, never hooks.
    .flatMap((child) =>
      child instanceof Y.XmlElement || child instanceof Y.XmlText
        ? [child.clone()]
        : [],
    );
  if (children.length === 0) return;
  target.transact(() => {
    const fragment = target.getXmlFragment(DOCUMENT_FRAGMENT);
    fragment.insert(fragment.length, children);
  }, origin);
}

/** `doc`'s document fragment, alone, in a new Y.Doc's state. */
export function documentOnlyState(doc: Y.Doc): Uint8Array {
  const copy = new Y.Doc();
  try {
    cloneDocumentInto(doc, copy);
    return Y.encodeStateAsUpdate(copy);
  } finally {
    copy.destroy();
  }
}

/**
 * `state` without its comments. A state that never had a `comments` root
 * comes back unchanged (the same bytes, its history kept).
 */
export function stateWithoutComments(state: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return doc.share.has(COMMENTS_ROOT) ? documentOnlyState(doc) : state;
  } finally {
    doc.destroy();
  }
}
