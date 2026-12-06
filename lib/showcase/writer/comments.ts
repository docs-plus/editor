/**
 * The showcase's comment threads in the comments model
 * (`lib/comments/model.ts`): one flat `comments` map, anchored to the exact
 * quote with Yjs relative positions as the editor makes them (start sticks
 * to the first quoted character, end to the last), with fixed authors,
 * ids and times so a re-run writes the same entries.
 *
 * The sandbox doesn't take comments today (its documents may hold only the
 * editor fragment, `ALLOWED_ROOTS.sandbox`), so the seed builds and checks
 * them on a copy and doesn't write them; see the runbook.
 */
import * as Y from "yjs";

import { cleanAuthorName, cleanBody, cleanQuote } from "@/lib/comments/clean";
import { checkEntry } from "@/lib/comments/entry-check";
import { CLIENT_LIMITS } from "@/lib/comments/limits";
import {
  type Anchors,
  type Author,
  anchorKey,
  COMMENT_ORIGIN,
  COMMENTS_ROOT,
  type CommentValue,
  type Message,
  messageKey,
  type Status,
  statusKey,
  THREAD_VERSION,
  type ThreadHead,
  threadKey,
} from "@/lib/comments/model";
import {
  DOCUMENT_FRAGMENT,
  getHeadlessSchema,
} from "@/lib/headless/headless-schema";
import { CARET_COLORS } from "@/lib/identity-rules";
import type { ShowcaseComment, ShowcasePerson } from "@/lib/showcase/types";
import { stableId } from "@/lib/showcase/writer/ids";

/** The first thread's time: 2026-11-16 09:00 UTC. Fixed, never `now`. */
export const SHOWCASE_COMMENT_TIME = Date.UTC(2026, 10, 16, 9, 0);
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** Stands in for an inline node, so a quote never matches across one. */
const LEAF = "￼";

interface Segment {
  text: Y.XmlText;
  /** Offset of the segment in its block's text. */
  start: number;
  length: number;
}

interface Block {
  text: string;
  segments: Segment[];
}

/** Every textblock's text, with the Yjs text each run lives in. */
function textBlocks(fragment: Y.XmlFragment): Block[] {
  const schema = getHeadlessSchema();
  const blocks: Block[] = [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (!schema.nodes[child.nodeName]?.isTextblock) {
        visit(child);
        continue;
      }
      const block: Block = { text: "", segments: [] };
      for (const inline of child.toArray()) {
        if (inline instanceof Y.XmlText) {
          const run = (inline.toDelta() as { insert: unknown }[])
            .map((op) => (typeof op.insert === "string" ? op.insert : LEAF))
            .join("");
          block.segments.push({
            text: inline,
            start: block.text.length,
            length: run.length,
          });
          block.text += run;
        } else block.text += LEAF;
      }
      blocks.push(block);
    }
  };
  visit(fragment);
  return blocks;
}

function segmentAt(block: Block, offset: number): Segment {
  const found = block.segments.find(
    (s) => offset >= s.start && offset < s.start + s.length,
  );
  if (!found) throw new Error("offset outside the block's text");
  return found;
}

/**
 * The anchors of the one place `quote` occurs in `ydoc`'s editor text, or
 * why there isn't one (missing, ambiguous).
 */
export function anchorQuote(
  ydoc: Y.Doc,
  quote: string,
): { anchors: Pick<Anchors, "s" | "e"> } | { problem: string } {
  if (!quote || quote.includes(LEAF)) return { problem: "empty quote" };
  const hits: { block: Block; at: number }[] = [];
  for (const block of textBlocks(ydoc.getXmlFragment(DOCUMENT_FRAGMENT))) {
    for (
      let at = block.text.indexOf(quote);
      at >= 0;
      at = block.text.indexOf(quote, at + 1)
    )
      hits.push({ block, at });
  }
  if (hits.length !== 1)
    return {
      problem:
        hits.length === 0
          ? "doesn't occur in one block of the document"
          : `occurs ${hits.length} times`,
    };
  const [{ block, at }] = hits;
  const last = at + quote.length - 1;
  const first = segmentAt(block, at);
  const end = segmentAt(block, last);
  const s = Y.encodeRelativePosition(
    Y.createRelativePositionFromTypeIndex(first.text, at - first.start, 0),
  );
  const e = Y.encodeRelativePosition(
    Y.createRelativePositionFromTypeIndex(end.text, last - end.start + 1, -1),
  );
  return { anchors: { s, e } };
}

/** A person as a comment author: a stable id, a clean name, a caret colour. */
export function authorFor(
  namespace: string,
  person: ShowcasePerson,
): Author | null {
  const color = CARET_COLORS.find(
    (k) => k.toLowerCase() === person.color.toLowerCase(),
  );
  const name = cleanAuthorName(person.name);
  if (!color || !name) return null;
  return { id: stableId("author", namespace, person.id), n: name, k: color };
}

export interface ThreadsInput {
  namespace: string;
  docId: string;
  slug: string;
  comments: readonly ShowcaseComment[];
  people: readonly ShowcasePerson[];
}

/**
 * The `comments` map entries for a document's threads, anchored in
 * `ydoc` (which must hold the document). Thread `i` opens at
 * {@link SHOWCASE_COMMENT_TIME} plus `i` hours; replies follow seven
 * minutes apart; a resolved thread is resolved five minutes after its
 * last message by that message's author. Every entry passes the server's
 * per-entry check (`checkEntry`).
 */
export function buildThreadEntries(
  ydoc: Y.Doc,
  { namespace, docId, slug, comments, people }: ThreadsInput,
): { entries: [string, CommentValue][]; problems: string[] } {
  const problems: string[] = [];
  const entries: [string, CommentValue][] = [];
  const authors = new Map<string, Author>();
  for (const person of people) {
    const author = authorFor(namespace, person);
    if (author) authors.set(person.id, author);
    else
      problems.push(
        `person "${person.id}": the colour must be one of ${CARET_COLORS.join(", ")} and the name not empty`,
      );
  }
  const authorOf = (id: string, where: string) => {
    const author = authors.get(id);
    if (!author) problems.push(`${slug}: ${where} has unknown author "${id}"`);
    return author;
  };
  const checkNow = SHOWCASE_COMMENT_TIME + comments.length * HOUR_MS;

  comments.forEach((comment, index) => {
    const where = `comment ${index + 1} (${JSON.stringify(comment.quote.slice(0, 40))})`;
    const found = anchorQuote(ydoc, comment.quote);
    if ("problem" in found) {
      problems.push(`${slug}: ${where}: the quote ${found.problem}`);
      return;
    }
    const opener = authorOf(comment.author, where);
    if (!opener) return;
    const tid = stableId("thread", docId, String(index));
    const opened = SHOWCASE_COMMENT_TIME + index * HOUR_MS;
    const thread: [string, CommentValue][] = [
      [
        threadKey(tid),
        {
          v: THREAD_VERSION,
          q: cleanQuote(comment.quote),
          c: opened,
          au: opener,
        } satisfies ThreadHead,
      ],
      [anchorKey(tid), found.anchors],
      [
        messageKey(tid, tid),
        { au: opener, b: cleanBody(comment.body), c: opened } satisfies Message,
      ],
    ];
    let last = { author: opener, time: opened };
    (comment.replies ?? []).forEach((reply, r) => {
      const author = authorOf(reply.author, `${where} reply ${r + 1}`);
      if (!author) return;
      const time = opened + (r + 1) * 7 * MINUTE_MS;
      const mid = stableId("message", docId, String(index), String(r));
      thread.push([
        messageKey(tid, mid),
        { au: author, b: cleanBody(reply.body), c: time } satisfies Message,
      ]);
      last = { author, time };
    });
    if (comment.resolved)
      thread.push([
        statusKey(tid),
        {
          r: true,
          at: last.time + 5 * MINUTE_MS,
          by: last.author,
        } satisfies Status,
      ]);
    for (const [key, value] of thread) {
      const reason = checkEntry(key, value, {
        limits: CLIENT_LIMITS,
        now: checkNow,
      });
      if (reason)
        problems.push(
          `${slug}: ${where}: entry ${key} fails the check (${reason})`,
        );
    }
    entries.push(...thread);
  });
  if (comments.length > CLIENT_LIMITS.threads)
    problems.push(`${slug}: more than ${CLIENT_LIMITS.threads} threads`);
  return { entries, problems };
}

/** Writes the entries into `ydoc`'s `comments` map in one transaction. */
export function writeThreadEntries(
  ydoc: Y.Doc,
  entries: readonly [string, CommentValue][],
): void {
  const map = ydoc.getMap<CommentValue>(COMMENTS_ROOT);
  ydoc.transact(() => {
    for (const [key, value] of entries) map.set(key, value);
  }, COMMENT_ORIGIN);
}
