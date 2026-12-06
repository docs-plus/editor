import { afterEach, describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";

import type { CollabEditorFixture } from "../../helpers/collab-editor";
import {
  BODY,
  bodyShapes,
  closeAll,
  expectConverged,
  paragraph,
  twoWindows,
} from "../../helpers/remote-inline-caret";

/**
 * A collaborator's Enter, paste of paragraphs or join (Backspace at a
 * block's start) around your caret (#523). Yjs can't follow a block split:
 * y-tiptap keeps one half in the block's Yjs text and deletes the other
 * half's letters, typing them again in a new block, so your caret, after
 * a letter that moved, stayed at the split, at the end of the first half.
 * In a joined block it was lost and went to the document's end. The patch
 * maps the caret through the text blocks the change made around it, with
 * a block boundary as one more token (`blockSplitOrJoined`, `blocksAround`
 * and `mapThroughEdit`, `patches/@tiptap%2Fy-tiptap@3.3.1.patch`). A judge
 * fuzz is in `y-remote-caret-judge.test.ts`.
 *
 * Both windows share one server, so every edit reaches the other window
 * at once.
 */

afterEach(closeAll);

/** One keystroke at the caret, as typing makes it. */
const press = (site: CollabEditorFixture, char: string) =>
  site.editor.commands.insertContent(char);

/** Where the second body block's content starts, after a first of `size`. */
const second = (size: number) => BODY + size + 2;

/** Pastes `parts` as paragraphs at `pos`, the first and last joining the text around. */
function pasteParagraphs(
  site: CollabEditorFixture,
  pos: number,
  parts: string[],
) {
  const { schema } = site.editor;
  const nodes = parts.map((text) =>
    schema.nodes.paragraph.create(null, text ? schema.text(text) : null),
  );
  site.editor.view.dispatch(
    site.editor.state.tr.replace(
      pos,
      pos,
      new Slice(Fragment.from(nodes), 1, 1),
    ),
  );
}

/** Opens two windows on `blocks`, puts A's caret at `caret`, runs B's `edit`, and types `!` in A. */
function afterRemote(
  blocks: JSONContent[],
  caret: number,
  edit: (b: CollabEditorFixture) => void,
) {
  const { a, b } = twoWindows(blocks);
  a.editor.commands.setTextSelection(caret);
  edit(b);
  press(a, "!");
  expectConverged(a, b);
  return bodyShapes(a.editor.state.doc);
}

describe("a collaborator's Enter in your paragraph", () => {
  const enterAt = (at: number) => (b: CollabEditorFixture) => {
    b.editor.commands.setTextSelection(BODY + at);
    b.editor.commands.splitBlock();
  };

  it("keeps your caret before the same letter when it is before the caret (#523)", () => {
    for (const [start, caret, at, expected] of [
      // #523's repro: the caret after `quick`, Enter after `qu`.
      ["quickbrown", 5, 2, "qu§ick!brown"],
      ["quickbrown", 5, 0, "§quick!brown"],
      ["quickbrown", 5, 4, "quic§k!brown"],
      // The caret at the end: it stays after the last letter.
      ["quickbrown", 10, 2, "qu§ickbrown!"],
      // With a hard break or a smart chip before or after the split.
      ["qu|ickbrown", 6, 2, "qu§|ick!brown"],
      ["qu|ickbrown", 6, 4, "qu|i§ck!brown"],
      ["quickbr|own", 5, 2, "qu§ick!br|own"],
      ["quickbr|own", 10, 4, "quic§kbr|ow!n"],
      ["qu@ickbrown", 6, 1, "q§u@ick!brown"],
    ] as const) {
      expect({
        start,
        caret,
        at,
        got: afterRemote([paragraph(start)], BODY + caret, enterAt(at)),
      }).toEqual({
        start,
        caret,
        at,
        got: expected,
      });
      closeAll();
    }
  });

  it("leaves your caret where it was when the Enter is after it", () => {
    for (const [start, caret, at, expected] of [
      ["quickbrown", 5, 7, "quick!br§own"],
      ["quickbrown", 0, 2, "!qu§ickbrown"],
      ["qu|ickbrown", 3, 6, "qu|!ick§brown"],
    ] as const) {
      expect({
        start,
        at,
        got: afterRemote([paragraph(start)], BODY + caret, enterAt(at)),
      }).toEqual({
        start,
        at,
        got: expected,
      });
      closeAll();
    }
  });

  it("puts your caret on either side of an Enter at the caret", () => {
    for (const start of ["quickbrown", "quickbr|own", "qu|ickbrown"]) {
      const got = afterRemote([paragraph(start)], BODY + 5, enterAt(5));
      const head = start.slice(0, 5);
      const tail = start.slice(5);
      expect([`${head}!§${tail}`, `${head}§!${tail}`]).toContain(got);
      closeAll();
    }
  });

  it("keeps your caret before the same letter in a split list item", () => {
    const { a, b } = twoWindows([
      {
        type: "bulletList",
        content: [{ type: "listItem", content: [paragraph("quickbrown")] }],
      },
    ]);
    // Title, list, item and paragraph open before the text.
    const text = BODY + 2;
    a.editor.commands.setTextSelection(text + 5);
    b.editor.commands.setTextSelection(text + 2);
    b.editor.commands.splitListItem("listItem");
    press(a, "!");
    expectConverged(a, b);
    const items: string[] = [];
    a.editor.state.doc.child(1).forEach((item) => {
      items.push(item.textContent);
    });
    expect(items).toEqual(["qu", "ick!brown"]);
  });

  it("keeps a selection on the same letters", () => {
    const { a, b } = twoWindows([paragraph("quickbrown")]);
    a.editor.commands.setTextSelection({ from: BODY + 3, to: BODY + 7 });
    enterAt(1)(b);
    const { from, to } = a.editor.state.selection;
    expect(a.editor.state.doc.textBetween(from, to)).toBe("ckbr");
    expect(a.editor.state.doc.resolve(from).index(0)).toBe(2);
  });
});

describe("a collaborator's paste of paragraphs in your paragraph", () => {
  it("keeps your caret before the same letter when the paste is before it (#523)", () => {
    for (const [start, caret, at, parts, expected] of [
      ["quickbrown", 5, 2, ["X", "Y"], "quX§Yick!brown"],
      ["quickbrown", 5, 0, ["X", "Y"], "X§Yquick!brown"],
      ["quickbrown", 5, 2, ["X", "Y", "Z"], "quX§Y§Zick!brown"],
      ["quickbrown", 5, 2, ["", ""], "qu§ick!brown"],
      ["quickbr|own", 5, 4, ["X", "Y"], "quicX§Yk!br|own"],
      ["qu|ickbrown", 6, 2, ["X", "Y"], "quX§Y|ick!brown"],
    ] as const) {
      expect({
        start,
        at,
        parts,
        got: afterRemote([paragraph(start)], BODY + caret, (b) =>
          pasteParagraphs(b, BODY + at, [...parts]),
        ),
      }).toEqual({ start, at, parts, got: expected });
      closeAll();
    }
  });

  it("leaves your caret where it was when the paste is after it", () => {
    expect(
      afterRemote([paragraph("quickbr|own")], BODY + 5, (b) =>
        pasteParagraphs(b, BODY + 6, ["X", "Y"]),
      ),
    ).toBe("quick!bX§Yr|own");
  });
});

describe("a collaborator's join of your paragraph", () => {
  const blocks = [paragraph("abcd"), paragraph("quickbrown")];
  const backspace = (b: CollabEditorFixture) => {
    b.editor.commands.setTextSelection(second(4));
    b.editor.commands.joinBackward();
  };
  const del = (b: CollabEditorFixture) => {
    b.editor.commands.setTextSelection(BODY + 4);
    b.editor.commands.joinForward();
  };

  it("keeps your caret before the same letter in the joined block", () => {
    for (const join of [backspace, del]) {
      for (const [caret, expected] of [
        [second(4) + 3, "abcdqui!ckbrown"],
        [second(4), "abcd!quickbrown"],
        [second(4) + 10, "abcdquickbrown!"],
        // In the block that stays: Yjs keeps it.
        [BODY + 2, "ab!cdquickbrown"],
      ] as const) {
        expect({
          join: join.name,
          caret,
          got: afterRemote(blocks, caret, join),
        }).toEqual({
          join: join.name,
          caret,
          got: expected,
        });
        closeAll();
      }
    }
  });

  it("keeps your caret before the same letter through a deletion across blocks", () => {
    const range = (b: CollabEditorFixture) =>
      b.editor.commands.deleteRange({ from: BODY + 3, to: second(4) + 1 });
    for (const [caret, expected] of [
      [second(4) + 3, "abcui!ckbrown"],
      [second(4) + 10, "abcuickbrown!"],
      // Inside the deleted span: where it was deleted.
      [second(4), "abc!uickbrown"],
    ] as const) {
      expect({ caret, got: afterRemote(blocks, caret, range) }).toEqual({
        caret,
        got: expected,
      });
      closeAll();
    }
  });

  it("keeps a caret whose block is joined with hard breaks around", () => {
    expect(
      afterRemote(
        [paragraph("ab|cd"), paragraph("qu|ickbrown")],
        second(5) + 6,
        (b) => {
          b.editor.commands.setTextSelection(second(5));
          b.editor.commands.joinBackward();
        },
      ),
    ).toBe("ab|cdqu|ick!brown");
  });
});
