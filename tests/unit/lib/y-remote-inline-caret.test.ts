import { afterEach, describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";

import { DocChipNode } from "@/lib/links/doc-chip-node";

import {
  type CollabEditorFixture,
  createCollabEditor,
} from "../../helpers/collab-editor";
import { randInt, seededRng } from "../../helpers/comment-fuzz-ops";

/**
 * A collaborator's inline node earlier in your text block (#470). A hard
 * break (or a smart chip) takes one ProseMirror position but no text, so
 * it leaves the block's `textContent` as it was and moves your caret one
 * place on. Upstream y-tiptap took that for a caret Yjs had put in the
 * wrong block (`isMisresolvedAfterStructuralChange`) and put it back at its
 * old offset, one place early: with the caret at the end of `quickbrown`
 * and a break added at offset 2, your next keystroke made `qu|ickbrow!n`.
 * The patch keeps the caret's offset in the block's text when the caret
 * is still in the block the recovery would pick, the text before it is
 * unchanged and the block's inline nodes changed (`placeByTextOffset`,
 * `patches/@tiptap%2Fy-tiptap@3.3.1.patch`).
 *
 * Both windows share one server, so every edit reaches the other window
 * at once: no concurrency is needed.
 */

const CHIP = {
  type: "docChip",
  attrs: { href: "tinydocy://doc/other", label: "Other" },
} as const;

const SCHEMA = (() => {
  const probe = createCollabEditor({ extensions: [DocChipNode] });
  const { schema } = probe;
  probe.destroy();
  return schema;
})();

/** `quick|brown` → paragraph content: `|` a hard break, `@` a smart chip. */
function inlineContent(text: string): JSONContent[] {
  return text
    .split(/([|@])/)
    .filter(Boolean)
    .map((part) =>
      part === "|"
        ? { type: "hardBreak" }
        : part === "@"
          ? { ...CHIP, attrs: { ...CHIP.attrs } }
          : { type: "text", text: part },
    );
}

const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  ...(text ? { content: inlineContent(text) } : {}),
});

const TITLE: JSONContent = {
  type: "heading",
  attrs: { level: 1 },
  content: [{ type: "text", text: "T" }],
};

const open: CollabEditorFixture[] = [];

afterEach(() => {
  for (const site of open.splice(0)) site.destroy();
});

/** Two windows on one server, holding the title and `blocks`. */
function twoWindows(blocks: JSONContent[]) {
  const server = prosemirrorJSONToYDoc(
    SCHEMA,
    { type: "doc", content: [TITLE, ...blocks] },
    "default",
  );
  const [a, b] = [0, 1].map(() =>
    createCollabEditor({ server, extensions: [DocChipNode] }),
  );
  open.push(a, b);
  return { a, b };
}

/** Where the body's first text block starts its content. */
const BODY = 4;

/** A text block's content as `quick|brown` (`|` break, `@` chip). */
function shape(node: JSONContent): string {
  return (node.content ?? [])
    .map((child) =>
      child.type === "hardBreak"
        ? "|"
        : child.type === "docChip"
          ? "@"
          : (child.text ?? ""),
    )
    .join("");
}

const bodyShape = (site: CollabEditorFixture, index = 1) =>
  shape(site.editor.state.doc.child(index).toJSON() as JSONContent);

/** One keystroke at the caret, as typing makes it. */
const press = (site: CollabEditorFixture, char: string) =>
  site.editor.commands.insertContent(char);

const insertAt = (site: CollabEditorFixture, pos: number, node: "|" | "@") => {
  site.editor.commands.insertContentAt(
    pos,
    node === "|" ? { type: "hardBreak" } : { ...CHIP },
  );
};

const deleteAt = (site: CollabEditorFixture, pos: number) => {
  site.editor.commands.deleteRange({ from: pos, to: pos + 1 });
};

/** Both windows and the server hold the same document. */
function expectConverged(a: CollabEditorFixture, b: CollabEditorFixture) {
  expect(a.editor.state.doc.toJSON()).toEqual(b.editor.state.doc.toJSON());
  expect(a.server.getXmlFragment("default").toString()).toBe(
    a.fragment.toString(),
  );
  expect(b.fragment.toString()).toBe(a.fragment.toString());
  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);
}

describe("a collaborator's inline node before your caret", () => {
  for (const node of ["|", "@"] as const) {
    const name = node === "|" ? "hard break" : "smart chip";

    it(`keeps your next keystroke at the caret after a ${name} is added before it`, () => {
      for (const [caret, at, ...expected] of [
        // #470's repro: the caret at the end, the node at offset 2.
        [10, 2, `qu${node}ickbrown!`],
        [5, 2, `qu${node}ick!brown`],
        [10, 0, `${node}quickbrown!`],
        // Near the end the split moves the letters after the node to a new
        // Yjs text (#445), so Yjs itself puts the caret before the node.
        [10, 9, `quickbrow${node}n!`],
        [10, 7, `quickbr${node}own!`],
        // At the caret: either side of the node (Yjs decides, by which side
        // of the split keeps its letters), never off the text.
        [5, 5, `quick${node}!brown`, `quick!${node}brown`],
        // After the caret: nothing to move (passed before the patch too).
        [5, 7, `quick!br${node}own`],
      ] as const) {
        const { a, b } = twoWindows([paragraph("quickbrown")]);
        a.editor.commands.setTextSelection(BODY + caret);
        insertAt(b, BODY + at, node);
        press(a, "!");
        expectConverged(a, b);
        const text = bodyShape(a);
        expect({
          caret,
          at,
          text,
          ok: expected.includes(text as never),
        }).toEqual({
          caret,
          at,
          text,
          ok: true,
        });
        for (const site of open.splice(0)) site.destroy();
      }
    });

    it(`keeps your next keystroke at the caret after a ${name} before it is deleted`, () => {
      for (const [start, caret, at, expected] of [
        [`qu${node}ickbrown`, 11, 2, "quickbrown!"],
        // The caret right after a leading node lands at the block start.
        [`${node}quickbrown`, 1, 0, "!quickbrown"],
        [`quick${node}brown`, 6, 5, "quick!brown"],
      ] as const) {
        const { a, b } = twoWindows([paragraph(start)]);
        a.editor.commands.setTextSelection(BODY + caret);
        deleteAt(b, BODY + at);
        press(a, "!");
        expectConverged(a, b);
        expect({ start, caret, text: bodyShape(a) }).toEqual({
          start,
          caret,
          text: expected,
        });
        for (const site of open.splice(0)) site.destroy();
      }
    });
  }

  it("keeps your next keystroke at the caret when the same remote change also edits text", () => {
    // One remote transaction adds the node and edits the text, as a
    // collaborator's offline edits do when they arrive in one update. The
    // caret's offset in the text is mapped through the text edit; upstream's
    // recovery matched the block by its text's prefix and restored the old
    // block offset, and Yjs alone can lose the caret's letter when the node
    // splits the text it sits in.
    for (const [caret, at, node, edit, expected] of [
      // Text edited after the caret.
      [5, 2, "|", "XY@10", "qu|ick!brownXY"],
      [5, 2, "@", "XY@10", "qu@ick!brownXY"],
      [5, 2, "|", "del@9", "qu|ick!brow"],
      [5, 2, "|", "XY@7", "qu|ick!brXYown"],
      // Text edited before the caret.
      [5, 2, "|", "XY@0", "XYqu|ick!brown"],
      [5, 2, "|", "XY@1", "qXYu|ick!brown"],
      [5, 2, "|", "XY@4", "qu|icXYk!brown"],
      [5, 7, "|", "XY@1", "qXYuick!br|own"],
      [10, 9, "|", "XY@3", "quiXYckbrow|n!"],
      [5, 2, "|", "del@0", "u|ick!brown"],
    ] as const) {
      const { a, b } = twoWindows([paragraph("quickbrown")]);
      a.editor.commands.setTextSelection(BODY + caret);
      b.editor
        .chain()
        .command(({ tr }) => {
          tr.insert(
            BODY + at,
            node === "|"
              ? b.editor.schema.nodes.hardBreak.create()
              : b.editor.schema.nodes.docChip.create(CHIP.attrs),
          );
          const [what, where] = edit.split("@");
          const pos = tr.mapping.map(BODY + Number(where));
          if (what === "del") tr.delete(pos, pos + 1);
          else tr.insertText(what, pos);
          return true;
        })
        .run();
      press(a, "!");
      expectConverged(a, b);
      expect({ caret, at, node, edit, text: bodyShape(a) }).toEqual({
        caret,
        at,
        node,
        edit,
        text: expected,
      });
      for (const site of open.splice(0)) site.destroy();
    }
  });

  it("keeps your next keystrokes at the caret after several breaks, one at a time and at once", () => {
    const { a, b } = twoWindows([paragraph("quickbrown")]);
    a.editor.commands.setTextSelection(BODY + 8);
    insertAt(b, BODY + 1, "|");
    press(a, "1");
    insertAt(b, BODY + 4, "@");
    press(a, "2");
    // Two breaks in one transaction.
    b.editor
      .chain()
      .insertContentAt(BODY + 7, { type: "hardBreak" })
      .insertContentAt(BODY + 3, { type: "hardBreak" })
      .run();
    press(a, "3");
    expectConverged(a, b);
    expect(bodyShape(a)).toBe("q|u|i@ck|bro123wn");
  });

  it("keeps a selection on the same text when a break is added before it", () => {
    const { a, b } = twoWindows([paragraph("quickbrown")]);
    // `brown`, typed over below.
    a.editor.commands.setTextSelection({ from: BODY + 5, to: BODY + 10 });
    insertAt(b, BODY + 2, "|");
    expect(
      a.editor.state.doc.textBetween(
        a.editor.state.selection.from,
        a.editor.state.selection.to,
      ),
    ).toBe("brown");
    press(a, "!");
    expectConverged(a, b);
    expect(bodyShape(a)).toBe("qu|ick!");
  });

  it("keeps your next keystroke at the caret in a list item and a quote", () => {
    const inner = paragraph("quickbrown");
    const wraps: [JSONContent, number][] = [
      [{ type: "blockquote", content: [inner] }, 1],
      [
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [inner] }],
        },
        2,
      ],
    ];
    for (const [block, depth] of wraps) {
      const { a, b } = twoWindows([block]);
      // Into the quote's (or list item's) paragraph.
      const start = BODY + depth;
      a.editor.commands.setTextSelection(start + 10);
      insertAt(b, start + 2, "|");
      press(a, "!");
      expectConverged(a, b);
      const { parent } = a.editor.state.selection.$from;
      expect({ wrap: block.type, text: shape(parent.toJSON()) }).toEqual({
        wrap: block.type,
        text: "qu|ickbrown!",
      });
      for (const site of open.splice(0)) site.destroy();
    }
  });

  it("still follows a block that holds a break when a collaborator moves it", () => {
    // Upstream's recovery is for this: the moved block's Yjs texts are new,
    // so the caret is found again by the block's text and offset.
    const { a, b } = twoWindows([paragraph("first"), paragraph("qu|ickbrown")]);
    const second = BODY + a.editor.state.doc.child(1).nodeSize;
    a.editor.commands.setTextSelection(second + 11);
    const moved = b.editor.state.doc.child(2);
    const from = BODY - 1 + b.editor.state.doc.child(1).nodeSize;
    b.editor
      .chain()
      .command(({ tr }) => {
        tr.delete(from, from + moved.nodeSize).insert(BODY - 1, moved);
        return true;
      })
      .run();
    expect(bodyShape(a, 1)).toBe("qu|ickbrown");
    press(a, "!");
    expectConverged(a, b);
    expect([bodyShape(a, 1), bodyShape(a, 2)]).toEqual([
      "qu|ickbrown!",
      "first",
    ]);
  });

  it("keeps your caret's offset in the text, and its side of the nodes there, on any schedule", () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const rng = seededRng(seed);
      const { a, b } = twoWindows([paragraph("quickbrown")]);
      const block = (site: CollabEditorFixture) =>
        site.editor.state.doc.child(1);
      /**
       * A's caret: its offset in its block's text, how many inline nodes
       * sit at that offset, and how many of them are before the caret (the
       * line it is on, for breaks).
       */
      const caret = () => {
        const { $from } = a.editor.state.selection;
        const offset = $from.parent.textBetween(
          0,
          $from.parentOffset,
          "",
          () => "",
        ).length;
        let text = 0;
        let nodes = 0;
        let before = 0;
        $from.parent.forEach((child, pos) => {
          if (child.isText) text += child.nodeSize;
          else if (text === offset) {
            nodes += 1;
            if (pos < $from.parentOffset) before += 1;
          }
        });
        return { offset, nodes, before };
      };
      const newNode = (kind: number) =>
        kind === 0
          ? b.editor.schema.nodes.hardBreak.create()
          : b.editor.schema.nodes.docChip.create(CHIP.attrs);
      a.editor.commands.setTextSelection(
        BODY + randInt(rng, 0, block(a).content.size),
      );
      const steps: string[] = [];
      for (let step = 0; step < 12; step += 1) {
        const op = randInt(rng, 0, 4);
        const size = block(b).content.size;
        const was = caret();
        if (op === 3) {
          // A types at its caret: its text offset moves on by one.
          const text = block(a).textContent;
          press(a, "x");
          steps.push(`type@${was.offset}`);
          expect({ seed, steps, text: block(a).textContent }).toEqual({
            seed,
            steps,
            text: `${text.slice(0, was.offset)}x${text.slice(was.offset)}`,
          });
          continue;
        }
        if (op === 2) {
          const leaves: number[] = [];
          block(b).forEach((child, pos) => {
            if (!child.isText) leaves.push(pos);
          });
          if (leaves.length === 0) continue;
          const pos = leaves[randInt(rng, 0, leaves.length - 1)];
          deleteAt(b, BODY + pos);
          steps.push(`delete@${pos}`);
        } else if (op === 4) {
          // One transaction: a node anywhere, and text added or deleted
          // after A's caret (a collaborator's offline edits in one update),
          // at a later offset in the text. Text added at the caret's own
          // offset, on the far side of a node next to it, is a tie the text
          // can't break: Yjs decides, as for a node added at the caret.
          const later: number[] = [];
          const target = block(b);
          for (let pos = 1; pos <= size; pos += 1) {
            if (target.textBetween(0, pos, "", () => "").length > was.offset) {
              later.push(pos);
            }
          }
          const at = randInt(rng, 0, size);
          const kind = randInt(rng, 0, 1);
          const edit =
            later.length > 0 ? later[randInt(rng, 0, later.length - 1)] : -1;
          const typed = randInt(rng, 0, 1) === 0;
          b.editor
            .chain()
            .command(({ tr }) => {
              tr.insert(BODY + at, newNode(kind));
              if (edit === -1) return true;
              const pos = tr.mapping.map(BODY + edit);
              if (typed) tr.insertText("YZ", pos);
              else if (tr.doc.resolve(pos).nodeBefore?.isText)
                tr.delete(pos - 1, pos);
              return true;
            })
            .run();
          steps.push(
            `${kind === 0 ? "|" : "@"}@${at}+${typed ? "YZ" : "del"}@${edit}`,
          );
        } else {
          const pos = randInt(rng, 0, size);
          insertAt(b, BODY + pos, op === 0 ? "|" : "@");
          steps.push(`${op === 0 ? "|" : "@"}@${pos}`);
        }
        const now = caret();
        // The same offset in the text, and, unless a node was added or
        // deleted at that offset, the same side of the nodes there.
        expect({ seed, steps, ...now }).toEqual({
          seed,
          steps,
          offset: was.offset,
          nodes: now.nodes,
          before: now.nodes === was.nodes ? was.before : now.before,
        });
      }
      expectConverged(a, b);
      for (const site of open.splice(0)) site.destroy();
    }
    // Work-bound, not a time budget (about 1 s alone).
  }, 30_000);
});
