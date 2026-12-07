import { afterEach, describe, expect, it } from "bun:test";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  Fragment,
  type Node as ProseMirrorNode,
  Slice,
} from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

import type { CollabEditorFixture } from "../../helpers/collab-editor";
import { randInt, seededRng } from "../../helpers/comment-fuzz-ops";
import {
  BODY,
  bodyOffset,
  bodyShape,
  bodyShapes,
  CHIP,
  closeAll,
  expectConverged,
  paragraph,
  readings,
  type ShapeEdit,
  twoWindows,
} from "../../helpers/remote-inline-caret";

/**
 * Your caret (or both ends of your selection) through one remote change
 * in its text block (#496), judged against where the collaborator really
 * edited: ProseMirror's mapping of their transaction, either side of an
 * insert at the caret. The change adds or deletes inline nodes (a hard
 * break, a smart chip) and edits text in up to three places, as a
 * collaborator's offline edits do when they arrive in one update; some
 * documents are edited first, so their Yjs texts are split or emptied.
 *
 * Where a case misses, it is checked against every reading of the change
 * (`readings`): repeated letters can make the change read as another edit,
 * which no client can tell apart.
 *
 * A second judge (`judgeBlocksCase`, #523) makes a change that splits,
 * joins or re-makes the caret's text block: Enter, a paste of paragraphs,
 * Backspace at a block's start, a deletion into a later block. It judges
 * the body's blocks as one shape, `§` between them.
 *
 * `REMOTE_CARET_JUDGE_SEEDS=n` runs seeds 1 to `n` per alphabet (60 by
 * default, where `MISSES` and `BLOCK_MISSES` hold);
 * `REMOTE_CARET_JUDGE_OUT=file` appends one JSON line per case, to compare
 * two builds of the patch (#496 ran 5,000 per alphabet against `main`'s,
 * #523 2,000); `REMOTE_CARET_JUDGE_ONLY=a#114` (or `blocks:a#114`) runs
 * one case.
 */
const DEFAULT_SEEDS = 60;
const SEEDS = Number(process.env.REMOTE_CARET_JUDGE_SEEDS) || DEFAULT_SEEDS;
const OUT = process.env.REMOTE_CARET_JUDGE_OUT;
const ONLY = process.env.REMOTE_CARET_JUDGE_ONLY;

const ALPHABETS = ["a", "ab", "aab", " ", "quickbrown"] as const;

afterEach(closeAll);

type Rng = () => number;

const pick = (rng: Rng, letters: string, count: number) => {
  let out = "";
  for (let i = 0; i < count; i += 1) {
    out += letters[randInt(rng, 0, letters.length - 1)];
  }
  return out;
};

/** The body block's inline children: block offset and whether a letter. */
function tokens(site: CollabEditorFixture | Transaction) {
  const doc = "editor" in site ? site.editor.state.doc : site.doc;
  const out: { pos: number; letter: boolean }[] = [];
  doc.child(1).forEach((child, pos) => {
    if (child.isText) {
      for (let i = 0; i < child.nodeSize; i += 1) {
        out.push({ pos: pos + i, letter: true });
      }
    } else out.push({ pos, letter: false });
  });
  return out;
}

const newNode = (site: CollabEditorFixture, kind: "|" | "@") =>
  kind === "|"
    ? site.editor.schema.nodes.hardBreak.create()
    : site.editor.schema.nodes.docChip.create(CHIP.attrs);

/** One plain edit in one window, synced at once (splits Yjs texts). */
function editFirst(rng: Rng, site: CollabEditorFixture, alphabet: string) {
  const size = site.editor.state.doc.child(1).content.size;
  const op = randInt(rng, 0, 2);
  const at = BODY + randInt(rng, 0, size);
  if (op === 0) {
    site.editor.commands.insertContentAt(
      at,
      pick(rng, alphabet, randInt(rng, 1, 2)),
    );
  } else if (op === 1) {
    site.editor.commands.insertContentAt(
      at,
      randInt(rng, 0, 1) ? { type: "hardBreak" } : { ...CHIP },
    );
  } else if (size > 1) {
    const from = BODY + randInt(rng, 0, size - 1);
    site.editor.commands.deleteRange({ from, to: from + 1 });
  }
}

interface Judged {
  key: string;
  start: string;
  end: string;
  edits: ShapeEdit[];
  /** The selection's anchor and head before (block offsets). */
  was: number[];
  /** Where they went (-1: out of the block). */
  got: number[];
  /** Where the collaborator's mapping puts them: before and after an insert there. */
  truth: number[][];
  ok: boolean;
  /** For a miss: whether each end is where some reading of the change puts it. */
  inReadings?: boolean[];
}

function judgeCase(alphabet: string, seed: number): Judged {
  const rng = seededRng(seed * 7 + ALPHABETS.indexOf(alphabet as never));
  let start = pick(rng, alphabet, randInt(rng, 4, 12));
  for (let i = randInt(rng, 0, 2); i > 0; i -= 1) {
    const at = randInt(rng, 0, start.length);
    start = `${start.slice(0, at)}${randInt(rng, 0, 1) ? "|" : "@"}${start.slice(at)}`;
  }
  const { a, b } = twoWindows([paragraph(start)]);
  if (randInt(rng, 0, 2) === 0) {
    for (let i = randInt(rng, 1, 3); i > 0; i -= 1) {
      editFirst(rng, randInt(rng, 0, 1) ? a : b, alphabet);
    }
    start = bodyShape(a);
  }
  const size = a.editor.state.doc.child(1).content.size;
  const anchor = randInt(rng, 0, size);
  const head = randInt(rng, 0, 2) === 0 ? randInt(rng, 0, size) : anchor;
  a.editor.commands.setTextSelection({ from: BODY + anchor, to: BODY + head });
  const was = [anchor, head];

  // One remote transaction: 0–2 node ops and 0–3 text edits, shuffled.
  const hasNodes = tokens(b).some((token) => !token.letter);
  const nodeOps = hasNodes
    ? [0, 1, 1, 1, 2][randInt(rng, 0, 4)]
    : randInt(rng, 1, 2);
  const textOps = randInt(rng, nodeOps === 0 ? 1 : 0, 3);
  const ops = [
    ...Array<"node">(nodeOps).fill("node"),
    ...Array<"text">(textOps).fill("text"),
  ];
  for (let i = ops.length - 1; i > 0; i -= 1) {
    const j = randInt(rng, 0, i);
    [ops[i], ops[j]] = [ops[j], ops[i]];
  }
  const edits: ShapeEdit[] = [];
  let truth: number[][] = [];
  b.editor
    .chain()
    .command(({ tr }) => {
      for (const op of ops) {
        const now = tokens(tr);
        const nodes = now.filter((token) => !token.letter);
        const letters = now.filter((token) => token.letter);
        const at = BODY + randInt(rng, 0, now.length);
        const remove = (list: typeof now) => {
          const { pos } = list[randInt(rng, 0, list.length - 1)];
          edits.push({ remove: bodyToken(tr, pos) });
          tr.delete(BODY + pos, BODY + pos + 1);
        };
        if (op === "node") {
          if (nodes.length > 0 && randInt(rng, 0, 1) === 0) remove(nodes);
          else {
            const kind = randInt(rng, 0, 1) ? "|" : "@";
            edits.push({ insert: kind });
            tr.insert(at, newNode(b, kind));
          }
        } else if (letters.length > 0 && randInt(rng, 0, 2) === 0) {
          remove(letters);
        } else {
          const typed = pick(rng, alphabet, randInt(rng, 1, 2));
          edits.push({ insert: typed });
          tr.insertText(typed, at);
        }
      }
      // Each insert at the caret can go on either side of it.
      truth = was.map((x) => {
        let at = [BODY + x];
        for (const map of tr.mapping.maps) {
          at = [
            ...new Set(
              at.flatMap((pos) => [map.map(pos, -1), map.map(pos, 1)]),
            ),
          ];
        }
        return at.map((pos) => pos - BODY).sort((p, q) => p - q);
      });
      return true;
    })
    .run();

  expectConverged(a, b);
  const end = bodyShape(a);
  const block = a.editor.state.doc.child(1);
  const { anchor: gotAnchor, head: gotHead } = a.editor.state.selection;
  const got = [gotAnchor, gotHead].map((pos) => {
    const $pos = a.editor.state.doc.resolve(pos);
    return $pos.parent === block ? $pos.parentOffset : -1;
  });
  const ok = got.every((pos, i) => truth[i].includes(pos));
  const judged: Judged = {
    key: `${alphabet === " " ? "space" : alphabet}#${seed}`,
    start,
    end,
    edits,
    was,
    got,
    truth,
    ok,
  };
  if (!ok) {
    judged.inReadings = got.map(
      (pos, i) =>
        truth[i].includes(pos) ||
        readings(start, end, was[i], edits).includes(pos),
    );
  }
  return judged;
}

/** The body block's token at block offset `pos`: a letter, `|` or `@`. */
function bodyToken(tr: Transaction, pos: number): string {
  const block = tr.doc.child(1);
  const node = block.nodeAt(pos);
  if (node === null) throw new Error(`no token at ${pos}`);
  if (node.isText) return block.textBetween(pos, pos + 1);
  return node.type.name === "hardBreak" ? "|" : "@";
}

/**
 * Misses at the default 60 seeds per alphabet, and those outside every
 * reading: a ratchet, so a change can only lower them (then lower these).
 * `main` at 646240c, before #496, missed 27/10, 12/6, 9/5, 18/3 and 14/12.
 * At 5,000 seeds per alphabet (25,000 cases) #496 fixes 1,827 cases
 * `main` missed and misses 40 it got right, 14 of them outside every
 * reading: each time the collaborator typed and deleted the same letter
 * (36) or deleted and re-added a break or chip (4) around the caret in one
 * change, so their edit is not one of the cheapest readings of
 * the change and `main`'s old guess happened to match (the known limits in
 * `y-remote-inline-caret.test.ts`).
 */
const MISSES: Record<string, { misses: number; outside: number }> = {
  a: { misses: 23, outside: 3 },
  ab: { misses: 9, outside: 2 },
  aab: { misses: 6, outside: 2 },
  space: { misses: 16, outside: 1 },
  quickbrown: { misses: 3, outside: 1 },
};

const nameOf = (alphabet: string) => (alphabet === " " ? "space" : alphabet);

describe("your caret through one remote change in its text block", () => {
  for (const alphabet of ALPHABETS) {
    it(`goes where the collaborator edited, over the letters "${alphabet}"`, () => {
      let misses = 0;
      let outside = 0;
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        if (ONLY && ONLY !== `${nameOf(alphabet)}#${seed}`) continue;
        const judged = judgeCase(alphabet, seed);
        if (OUT) appendFileSync(OUT, `${JSON.stringify(judged)}\n`);
        if (!judged.ok) misses += 1;
        if (judged.inReadings?.includes(false)) outside += 1;
        closeAll();
      }
      if (SEEDS === DEFAULT_SEEDS && !ONLY) {
        const pinned = MISSES[nameOf(alphabet)];
        expect({ misses, outside }).toEqual({
          misses: Math.min(misses, pinned.misses),
          outside: Math.min(outside, pinned.outside),
        });
      }
      // Work-bound, not a time budget (about 1 s for all five alphabets).
    }, 600_000);
  }
});

/** A body block's content start and size in `doc`, for blocks 1 on. */
function bodyBlocks(doc: ProseMirrorNode) {
  const out: { start: number; size: number }[] = [];
  doc.forEach((child, offset, index) => {
    if (index > 0) out.push({ start: offset + 1, size: child.content.size });
  });
  return out;
}

/**
 * One remote change across the body's blocks: a split (Enter), a join
 * (Backspace at a block's start), a paste of two or three paragraphs, or a
 * deletion from one block into a later one (#523), with up to two text
 * edits, shuffled. A third of the documents hold two blocks with the same
 * text.
 */
function judgeBlocksCase(alphabet: string, seed: number): Judged {
  const rng = seededRng(seed * 11 + ALPHABETS.indexOf(alphabet as never));
  const blocks: string[] = [];
  for (let i = randInt(rng, 2, 3); i > 0; i -= 1) {
    let text = pick(rng, alphabet, randInt(rng, 2, 8));
    if (randInt(rng, 0, 2) === 0) {
      const at = randInt(rng, 0, text.length);
      text = `${text.slice(0, at)}${randInt(rng, 0, 1) ? "|" : "@"}${text.slice(at)}`;
    }
    blocks.push(text);
  }
  // A third of the cases copy a block's text into another block (#527's
  // review): upstream's recovery matches a block by its text. Its own
  // generator, so the other cases stay as they were.
  const copies = seededRng(seed * 13 + ALPHABETS.indexOf(alphabet as never));
  if (randInt(copies, 0, 2) === 0) {
    const copy = blocks[randInt(copies, 0, blocks.length - 1)];
    blocks.splice(randInt(copies, 0, blocks.length), 0, copy);
  }
  const { a, b } = twoWindows(blocks.map(paragraph));
  if (randInt(rng, 0, 2) === 0) {
    for (let i = randInt(rng, 1, 3); i > 0; i -= 1) {
      editFirst(rng, randInt(rng, 0, 1) ? a : b, alphabet);
    }
  }
  const start = bodyShapes(a.editor.state.doc);
  const anywhere = (doc: ProseMirrorNode) => {
    const block = bodyBlocks(doc)[randInt(rng, 0, bodyBlocks(doc).length - 1)];
    return block.start + randInt(rng, 0, block.size);
  };
  const anchor = anywhere(a.editor.state.doc);
  const head = randInt(rng, 0, 2) === 0 ? anywhere(a.editor.state.doc) : anchor;
  a.editor.commands.setTextSelection({ from: anchor, to: head });
  const was = [anchor, head].map((pos) => bodyOffset(a.editor.state.doc, pos));

  const structural = ["split", "join", "paste", "range"] as const;
  const ops: string[] = [structural[randInt(rng, 0, 3)]];
  if (randInt(rng, 0, 3) === 0) ops.push(structural[randInt(rng, 0, 3)]);
  for (let i = randInt(rng, 0, 2); i > 0; i -= 1) ops.push("text");
  for (let i = ops.length - 1; i > 0; i -= 1) {
    const j = randInt(rng, 0, i);
    [ops[i], ops[j]] = [ops[j], ops[i]];
  }
  const edits: ShapeEdit[] = [];
  let truth: number[][] = [];
  const startPositions = [anchor, head];
  b.editor
    .chain()
    .command(({ tr }) => {
      const { schema } = b.editor;
      for (const op of ops) {
        const now = bodyBlocks(tr.doc);
        if (op === "split") {
          tr.split(anywhere(tr.doc));
          edits.push({ insert: "§" });
        } else if (op === "join" && now.length > 1) {
          const i = randInt(rng, 0, now.length - 2);
          tr.delete(now[i].start + now[i].size, now[i + 1].start);
          edits.push({ remove: "§" });
        } else if (op === "paste") {
          const parts = Array.from({ length: randInt(rng, 2, 3) }, () =>
            pick(rng, alphabet, randInt(rng, 0, 2)),
          );
          tr.replace(
            anywhere(tr.doc),
            undefined,
            new Slice(
              Fragment.from(
                parts.map((text) =>
                  schema.nodes.paragraph.create(
                    null,
                    text ? schema.text(text) : null,
                  ),
                ),
              ),
              1,
              1,
            ),
          );
          edits.push({ insert: parts.join("§") });
        } else if (op === "range" && now.length > 1) {
          const i = randInt(rng, 0, now.length - 2);
          const j = randInt(rng, i + 1, now.length - 1);
          const from = now[i].start + randInt(rng, 0, now[i].size);
          const to = now[j].start + randInt(rng, 0, now[j].size);
          const shapes = bodyShapes(tr.doc);
          edits.push({
            remove: shapes.slice(
              bodyOffset(tr.doc, from),
              bodyOffset(tr.doc, to),
            ),
          });
          tr.delete(from, to);
        } else if (op === "text") {
          const at = anywhere(tr.doc);
          const $at = tr.doc.resolve(at);
          if ($at.nodeBefore?.isText && randInt(rng, 0, 2) === 0) {
            edits.push({ remove: $at.nodeBefore.text?.slice(-1) ?? "" });
            tr.delete(at - 1, at);
          } else {
            const typed = pick(rng, alphabet, randInt(rng, 1, 2));
            edits.push({ insert: typed });
            tr.insertText(typed, at);
          }
        }
      }
      // Each insert at the caret can go on either side of it.
      truth = startPositions.map((x) => {
        let at = [x];
        for (const map of tr.mapping.maps) {
          at = [
            ...new Set(
              at.flatMap((pos) => [map.map(pos, -1), map.map(pos, 1)]),
            ),
          ];
        }
        return at.map((pos) => bodyOffset(tr.doc, pos)).sort((p, q) => p - q);
      });
      return true;
    })
    .run();

  expectConverged(a, b);
  const end = bodyShapes(a.editor.state.doc);
  const { anchor: gotAnchor, head: gotHead } = a.editor.state.selection;
  const got = [gotAnchor, gotHead].map((pos) =>
    bodyOffset(a.editor.state.doc, pos),
  );
  const ok = got.every((pos, i) => truth[i].includes(pos));
  const judged: Judged = {
    key: `blocks:${nameOf(alphabet)}#${seed}`,
    start,
    end,
    edits,
    was,
    got,
    truth,
    ok,
  };
  if (!ok) {
    judged.inReadings = got.map(
      (pos, i) =>
        truth[i].includes(pos) ||
        readings(start, end, was[i], edits).includes(pos),
    );
  }
  return judged;
}

/**
 * Misses at the default 60 seeds per alphabet for `judgeBlocksCase`, and
 * those outside every reading: a ratchet, as `MISSES`. Before #523 the
 * patch missed 27/19, 21/16, 28/23, 23/18 and 26/22. At 2,000 seeds per
 * alphabet (10,000 cases, 3,107 with two blocks of the same text) #523
 * fixes 2,443 cases the patch missed before and misses 127 it got right,
 * 73 of them outside every reading: most where the collaborator deleted a
 * span holding the caret (Yjs's deletion point was right; any letter's
 * place in the span is as cheap) or repeated letters let another place fit
 * and Yjs's guess was right (Limits in the upstream report).
 */
const BLOCK_MISSES: Record<string, { misses: number; outside: number }> = {
  a: { misses: 18, outside: 7 },
  ab: { misses: 13, outside: 5 },
  aab: { misses: 14, outside: 5 },
  space: { misses: 11, outside: 5 },
  quickbrown: { misses: 5, outside: 1 },
};

describe("your caret through one remote change that splits or joins blocks", () => {
  for (const alphabet of ALPHABETS) {
    it(`goes where the collaborator edited, over the letters "${alphabet}"`, () => {
      let misses = 0;
      let outside = 0;
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        if (ONLY && ONLY !== `blocks:${nameOf(alphabet)}#${seed}`) continue;
        const judged = judgeBlocksCase(alphabet, seed);
        if (OUT) appendFileSync(OUT, `${JSON.stringify(judged)}\n`);
        if (!judged.ok) misses += 1;
        if (judged.inReadings?.includes(false)) outside += 1;
        closeAll();
      }
      if (SEEDS === DEFAULT_SEEDS && !ONLY) {
        const pinned = BLOCK_MISSES[nameOf(alphabet)];
        expect({ misses, outside }).toEqual({
          misses: Math.min(misses, pinned.misses),
          outside: Math.min(outside, pinned.outside),
        });
      }
    }, 600_000);
  }
});

/** Edit-table cells a selection may still spend (`MAX_EDIT_CELLS`). */
type Budget = { cells: number };

type MapThroughEdit = (
  prev: Int32Array,
  next: Int32Array,
  at: number,
  y: number,
  kept: boolean,
  recovered: number,
  budget: Budget,
) => number;

/** Where the edit tables are filled, row by row (`editCosts`). */
const TABLE_FILL = "const row = new Float64Array(cols + 1);";

/**
 * The patch's `mapThroughEdit` and the helpers it calls, read from the
 * installed y-tiptap build (they are not exported), with a count of every
 * table cell they fill (`filled.cells`), kept apart from the patch's own
 * budget.
 */
function patchedMapThroughEdit() {
  const source = readFileSync(
    join(
      import.meta.dir,
      "../../../node_modules/@tiptap/y-tiptap/dist/index.js",
    ),
    "utf8",
  );
  const from = source.indexOf("const inlineTokens = ");
  const to = source.indexOf("const relativePositionKept = ");
  expect(from >= 0 && to > from).toBe(true);
  const helpers = source.slice(from, to);
  expect(helpers).toContain(TABLE_FILL);
  const filled = { cells: 0 };
  const counted = helpers.replace(
    TABLE_FILL,
    `${TABLE_FILL}\nfilled.cells += (cols + 1) * (to - from + 1);`,
  );
  const { mapThroughEdit, maxCells } = new Function(
    "filled",
    `${counted}\nreturn { mapThroughEdit, maxCells: MAX_EDIT_CELLS };`,
  )(filled) as { mapThroughEdit: MapThroughEdit; maxCells: number };
  return { mapThroughEdit, maxCells, filled };
}

/**
 * Every offset in `next` that `at` in `prev` goes to through one of the
 * cheapest edits (a letter weighs more than all inline nodes together),
 * by the full table: the reference for `mapThroughEdit`.
 */
function cheapestOffsets(prev: number[], next: number[], at: number) {
  const weight = 1 + [...prev, ...next].filter((t) => t >= 65536).length;
  const cost = (t: number) => (t >= 65536 ? 1 : weight);
  const table = (a: number[], b: number[]) => {
    const rows = [Array.from({ length: b.length + 1 }, () => 0)];
    for (let j = 1; j <= b.length; j += 1)
      rows[0][j] = rows[0][j - 1] + cost(b[j - 1]);
    for (let i = 1; i <= a.length; i += 1) {
      const row = [rows[i - 1][0] + cost(a[i - 1])];
      for (let j = 1; j <= b.length; j += 1) {
        row.push(
          Math.min(
            rows[i - 1][j] + cost(a[i - 1]),
            row[j - 1] + cost(b[j - 1]),
            a[i - 1] === b[j - 1] ? rows[i - 1][j - 1] : Infinity,
          ),
        );
      }
      rows.push(row);
    }
    return rows;
  };
  const before = table(prev, next)[at];
  const after = table([...prev].reverse(), [...next].reverse())[
    prev.length - at
  ].reverse();
  const least = Math.min(...before.map((c, j) => c + after[j]));
  return before.flatMap((c, j) => (c + after[j] === least ? [j] : []));
}

describe("mapping a position through a text block's change", () => {
  it("always lands where one of the cheapest edits puts it", () => {
    const { mapThroughEdit, maxCells } = patchedMapThroughEdit();
    const rng = seededRng(496);
    for (let round = 0; round < 3000; round += 1) {
      const letters = [[97], [97, 98], [97, 97, 98], [97, 98, 99, 100]][
        round % 4
      ];
      const token = () =>
        rng() < 0.2
          ? 65536 + randInt(rng, 0, 1)
          : letters[randInt(rng, 0, letters.length - 1)];
      const prev = Array.from({ length: randInt(rng, 0, 9) }, token);
      const next = [...prev];
      for (let edit = randInt(rng, 1, 4); edit > 0; edit -= 1) {
        if (next.length > 0 && rng() < 0.4)
          next.splice(randInt(rng, 0, next.length - 1), 1);
        else next.splice(randInt(rng, 0, next.length), 0, token());
      }
      const at = randInt(rng, 0, prev.length);
      const cheapest = cheapestOffsets(prev, next, at);
      const y = randInt(rng, 0, next.length);
      const kept = rng() < 0.5;
      const recovered = rng() < 0.5 ? -1 : randInt(rng, 0, next.length);
      const got = mapThroughEdit(
        Int32Array.from(prev),
        Int32Array.from(next),
        at,
        y,
        kept,
        recovered,
        { cells: maxCells },
      );
      expect({
        prev,
        next,
        at,
        y,
        kept,
        recovered,
        ok: cheapest.includes(got),
      }).toEqual({
        prev,
        next,
        at,
        y,
        kept,
        recovered,
        ok: true,
      });
    }
  });

  it("fills at most MAX_EDIT_CELLS table cells for one selection when a collaborator replaces a long span around it", () => {
    // One call compares the blocks up to about ten times (the least cost,
    // then each offset it checks, then the tables it picks from), and a
    // range's ends both map: they share one budget, so a remote paste over
    // the caret's span costs at most the cap, then goes to the recovery.
    const { mapThroughEdit, maxCells, filled } = patchedMapThroughEdit();
    const rng = seededRng(4960);
    const BREAK = 65536;
    const span = (letters: number[], length: number) =>
      Array.from({ length }, () =>
        rng() < 0.05 ? BREAK : letters[randInt(rng, 0, letters.length - 1)],
      );
    const outer = span([97, 98, 99], 60);
    let fellBack = 0;
    for (const letters of [[97], [97, 98], [97, 98, 99, 100]]) {
      for (let round = 0; round < 12; round += 1) {
        const length = 200 + randInt(rng, 0, 100);
        const prev = Int32Array.from([
          ...outer,
          ...span(letters, length),
          ...outer,
        ]);
        const next = Int32Array.from([
          ...outer,
          BREAK,
          ...span(letters, length),
          ...outer,
        ]);
        const budget = { cells: maxCells };
        filled.cells = 0;
        for (const at of [
          60 + randInt(rng, 0, length),
          60 + randInt(rng, 0, length),
        ]) {
          const got = mapThroughEdit(
            prev,
            next,
            at,
            at,
            rng() < 0.5,
            -1,
            budget,
          );
          if (got < 0) fellBack += 1;
          expect(got).toBeLessThanOrEqual(next.length);
        }
        expect({ letters, round, cells: filled.cells <= maxCells }).toEqual({
          letters,
          round,
          cells: true,
        });
      }
    }
    // Spans this long are past the cap: upstream's recovery places them.
    expect(fellBack).toBeGreaterThan(0);
    // A collaborator typing in a long paragraph stays far below it.
    const long = Int32Array.from(span([97, 98, 99], 5000));
    const typed = Int32Array.from([
      ...long.slice(0, 2000),
      120,
      BREAK,
      ...long.slice(2000),
    ]);
    const budget = { cells: maxCells };
    filled.cells = 0;
    expect(mapThroughEdit(long, typed, 3000, 3000, true, -1, budget)).toBe(
      3002,
    );
    expect(filled.cells).toBeLessThan(100);
  });
});
