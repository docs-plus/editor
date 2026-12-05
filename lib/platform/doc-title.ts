/**
 * The title and snippet a library document (desktop or web) gives the index, and the one
 * way the library renames it (details spec §2.3, offline data-model
 * revision §4.2 G4): the first heading is the only title. Pure Yjs on the
 * editor's fragment, so it works on an open document (y-tiptap shows the
 * edit) and on one opened headless for a rename alike.
 *
 * - `describeDoc` is `local-session`'s `describe`: read when a batch is
 *   sent, and it stops walking once the snippet is full.
 * - `setTitleText` replaces the title heading's text (its marks go with
 *   it), or puts a title heading first when the document has none yet.
 */
import * as Y from "yjs";

/** y-tiptap's fragment (`DOCUMENT_FRAGMENT` in `lib/headless`). */
const FRAGMENT = "default";
/** The engine's caps (`desktop/shared/limits.ts`). */
const TITLE_MAX = 200;
const SNIPPET_MAX = 300;

type DeltaItem = { insert?: unknown };
type Node = Y.XmlElement | Y.XmlText;

/**
 * The children of `parent`, one at a time (`firstChild`, `nextSibling`):
 * a walk that stops early never visits the rest, where `toArray()` would
 * copy every block of the document on each save.
 */
function* childrenOf(parent: Y.XmlFragment | Y.XmlElement): Generator<Node> {
  let child = parent.firstChild as Node | null;
  while (child) {
    yield child;
    child = child.nextSibling as Node | null;
  }
}

/** Appends `node`'s text to `out` until `out.text` reaches `max`. */
function collect(
  node: Y.XmlElement | Y.XmlText,
  out: { text: string },
  max: number,
): void {
  if (out.text.length >= max) return;
  if (node instanceof Y.XmlText) {
    for (const item of node.toDelta() as DeltaItem[])
      out.text += typeof item.insert === "string" ? item.insert : " ";
    return;
  }
  for (const child of childrenOf(node)) {
    collect(child, out, max);
    // Block boundaries read as spaces ("Item one Item two"); side-by-side
    // texts of one paragraph (two windows' first typing, #436) don't.
    if (child instanceof Y.XmlElement) out.text += " ";
    if (out.text.length >= max) return;
  }
}

/** Collapsed whitespace, cut to `max` UTF-16 units, never through a pair. */
function cut(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  let end = max;
  const code = clean.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return clean.slice(0, end).trimEnd();
}

function titleHeading(fragment: Y.XmlFragment): Y.XmlElement | null {
  const first = fragment.firstChild;
  return first instanceof Y.XmlElement && first.nodeName === "heading"
    ? first
    : null;
}

/** The library's title and snippet for `doc` (`local-session` `describe`). */
export function describeDoc(doc: Y.Doc): { title: string; snippet: string } {
  const fragment = doc.getXmlFragment(FRAGMENT);
  const heading = titleHeading(fragment);
  const title = { text: "" };
  if (heading) collect(heading, title, TITLE_MAX * 2);
  const body = { text: "" };
  for (const block of childrenOf(fragment)) {
    if (block === heading) continue;
    collect(block, body, SNIPPET_MAX * 2);
    body.text += " ";
    if (body.text.length >= SNIPPET_MAX * 2) break;
  }
  return {
    title: cut(title.text, TITLE_MAX),
    snippet: cut(body.text, SNIPPET_MAX),
  };
}

/** The title heading's text, as `describeDoc` reads it. */
export function titleText(doc: Y.Doc): string {
  return describeDoc(doc).title;
}

/**
 * Sets the document's title: the first heading's text becomes `title`. A
 * document with no title heading yet (never opened) gets one, with an
 * empty paragraph after it, as the editor's own seed makes. One
 * transaction, so it is one append.
 */
export function setTitleText(doc: Y.Doc, title: string): void {
  const text = cut(title, TITLE_MAX);
  doc.transact(() => {
    const fragment = doc.getXmlFragment(FRAGMENT);
    const heading = titleHeading(fragment);
    if (heading) {
      if (heading.length > 0) heading.delete(0, heading.length);
      if (text) heading.insert(0, [new Y.XmlText(text)]);
      return;
    }
    const made = new Y.XmlElement("heading");
    // y-tiptap stores node attributes as they are: level is a number.
    made.setAttribute("level", 1 as unknown as string);
    if (text) made.insert(0, [new Y.XmlText(text)]);
    const blocks: Y.XmlElement[] = [made];
    if (fragment.length === 0) blocks.push(new Y.XmlElement("paragraph"));
    fragment.insert(0, blocks);
  });
}
