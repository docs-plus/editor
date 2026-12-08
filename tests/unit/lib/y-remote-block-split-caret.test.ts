import { afterEach, describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import {
  Fragment,
  type Node as ProseMirrorNode,
  Slice,
} from "@tiptap/pm/model";

import type { CollabEditorFixture } from "../../helpers/collab-editor";
import {
  BODY,
  bodyShape,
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

describe("another block with your paragraph's text", () => {
  // Upstream's recovery finds a block by its text and that text's
  // occurrence, so once the caret's block is split or joined it found the
  // other, unchanged block with the old text and moved the caret there.
  const quick = [paragraph("quickbrown"), paragraph("middle")];

  it("keeps your caret in your paragraph through an Enter before it", () => {
    for (const blocks of [
      [...quick, paragraph("quickbrown")],
      [paragraph("quickbrown"), paragraph("quickbrown")],
    ]) {
      const got = afterRemote(blocks, BODY + 7, (b) => {
        b.editor.commands.setTextSelection(BODY + 2);
        b.editor.commands.splitBlock();
      });
      expect(got.split("§").slice(0, 2)).toEqual(["qu", "ickbr!own"]);
      closeAll();
    }
  });

  it("keeps your caret in your paragraph when the same update adds a block after the other", () => {
    // One update (offline edits syncing, a batch) splits your paragraph and
    // adds a block at the end: the other paragraph shifts by one place, not
    // by the two the change added, so only its identity finds it.
    const got = afterRemote(
      [...quick, paragraph("quickbrown"), paragraph("tail")],
      BODY + 7,
      (b) =>
        b.editor
          .chain()
          .command(({ tr }) => {
            tr.split(BODY + 2);
            tr.insert(
              tr.doc.content.size,
              b.editor.schema.nodes.paragraph.create(
                null,
                b.editor.schema.text("after0"),
              ),
            );
            return true;
          })
          .run(),
    );
    expect(got).toBe("qu§ickbr!own§middle§quickbrown§tail§after0");
  });

  it("keeps your caret in your paragraph through a paste before it", () => {
    expect(
      afterRemote([...quick, paragraph("quickbrown")], BODY + 7, (b) =>
        pasteParagraphs(b, BODY + 2, ["X", "Y"]),
      ),
    ).toBe("quX§Yickbr!own§middle§quickbrown");
  });

  it("keeps your caret in your paragraph through a join", () => {
    const blocks = [
      paragraph("intro"),
      paragraph("abcdef"),
      paragraph("middle"),
      paragraph("abcdef"),
    ];
    const join = (b: CollabEditorFixture) => {
      b.editor.commands.setTextSelection(second(5));
      b.editor.commands.joinBackward();
    };
    expect(afterRemote(blocks, second(5) + 3, join)).toBe(
      "introabc!def§middle§abcdef",
    );
  });

  it("still follows your paragraph when a collaborator moves it near or far", () => {
    const filler = Array.from({ length: 12 }, (_, i) => paragraph(`f${i}`));
    for (const [blocks, to] of [
      [[paragraph("quickbrown"), paragraph("other")], 1],
      [[paragraph("quickbrown"), ...filler], 12],
      [[paragraph("quickbrown"), ...filler, paragraph("quickbrown")], 6],
    ] as const) {
      const { a, b } = twoWindows([...blocks]);
      a.editor.commands.setTextSelection(BODY + 5);
      const { doc } = b.editor.state;
      const moved = doc.child(1);
      let at = BODY - 1;
      for (let i = 1; i <= to + 1; i++) at += doc.child(i).nodeSize;
      b.editor
        .chain()
        .command(({ tr }) => {
          tr.insert(at, moved).delete(BODY - 1, BODY - 1 + moved.nodeSize);
          return true;
        })
        .run();
      press(a, "!");
      expectConverged(a, b);
      expect(bodyShape(a, to + 1)).toBe("quick!brown");
      closeAll();
    }
  });
});

describe("another nested block with your block's text", () => {
  // Upstream's recovery recurses into the caret's list or quote and
  // matches a block by its text and occurrence, so after a split or join
  // of the caret's item it found the other item with the old text (#529).
  // The list or quote itself is a new node after the change, so the
  // duplicate is told apart by its text block's identity, not its
  // top-level block's.
  const item = (...content: JSONContent[]): JSONContent => ({
    type: "listItem",
    content,
  });
  const list = (...items: JSONContent[]): JSONContent => ({
    type: "bulletList",
    content: items,
  });

  /** Every text block's text after the title, and where its content starts. */
  const textBlocks = (doc: ProseMirrorNode) => {
    const out: { text: string; start: number }[] = [];
    doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      out.push({ text: node.textContent, start: pos + 1 });
      return false;
    });
    return out.slice(1);
  };

  /** Puts A's caret at `caret` in the `nth` text block, runs B's `edit` with every text block's start, types `!` in A, and returns the text blocks' texts. */
  function nestedAfterRemote(
    blocks: JSONContent[],
    nth: number,
    caret: number,
    edit: (b: CollabEditorFixture, starts: number[]) => void,
  ) {
    const { a, b } = twoWindows(blocks);
    const starts = textBlocks(a.editor.state.doc).map(({ start }) => start);
    a.editor.commands.setTextSelection(starts[nth] + caret);
    edit(b, starts);
    press(a, "!");
    expectConverged(a, b);
    // Without the empty paragraph the editor keeps after a trailing list.
    return textBlocks(a.editor.state.doc)
      .map(({ text }) => text)
      .filter(Boolean);
  }

  /** Puts A's caret after `quickbr` in the `nth` text block, has B split it after `qu`, and types `!` in A. */
  const splitAndType = (
    blocks: JSONContent[],
    nth: number,
    split = (b: CollabEditorFixture) =>
      b.editor.commands.splitListItem("listItem"),
  ) =>
    nestedAfterRemote(blocks, nth, 7, (b, starts) => {
      b.editor.commands.setTextSelection(starts[nth] + 2);
      split(b);
    });

  it("keeps your caret in your item through an Enter before it (#529)", () => {
    expect(
      splitAndType(
        [
          list(
            item(paragraph("quickbrown")),
            item(paragraph("middle")),
            item(paragraph("quickbrown")),
          ),
        ],
        0,
      ),
    ).toEqual(["qu", "ickbr!own", "middle", "quickbrown"]);
  });

  it("keeps your caret in your nested item through an Enter before it", () => {
    expect(
      splitAndType(
        [
          list(
            item(
              paragraph("intro"),
              list(
                item(paragraph("quickbrown")),
                item(paragraph("middle")),
                item(paragraph("quickbrown")),
              ),
            ),
          ),
        ],
        1,
      ),
    ).toEqual(["intro", "qu", "ickbr!own", "middle", "quickbrown"]);
  });

  it("keeps your caret in your item when the other is in another list", () => {
    expect(
      splitAndType(
        [
          list(item(paragraph("quickbrown"))),
          paragraph("middle"),
          list(item(paragraph("quickbrown"))),
        ],
        0,
      ),
    ).toEqual(["qu", "ickbr!own", "middle", "quickbrown"]);
  });

  it("keeps your caret in your quoted paragraph through an Enter before it", () => {
    expect(
      splitAndType(
        [
          {
            type: "blockquote",
            content: [
              paragraph("quickbrown"),
              paragraph("middle"),
              paragraph("quickbrown"),
            ],
          },
        ],
        0,
        (b) => b.editor.commands.splitBlock(),
      ),
    ).toEqual(["qu", "ickbr!own", "middle", "quickbrown"]);
  });

  it("keeps your caret in your item through a deletion joining it to the one before", () => {
    expect(
      nestedAfterRemote(
        [
          list(
            item(paragraph("abcdef")),
            item(paragraph("quickbrown")),
            item(paragraph("middle")),
            item(paragraph("quickbrown")),
          ),
        ],
        1,
        3,
        (b, starts) =>
          b.editor.commands.deleteRange({
            from: starts[0] + 3,
            to: starts[1] + 1,
          }),
      ),
    ).toEqual(["abcui!ckbrown", "middle", "quickbrown"]);
  });
});

describe("a paste or deletion past the table budget", () => {
  // More tokens than the selection's MAX_EDIT_CELLS: the change only adds
  // (or only removes) them, so its cost needs no table.
  const big = "x".repeat(70_000);

  it("keeps your caret before the same letter through a huge paste before it", () => {
    const got = afterRemote([paragraph("quickbrown")], BODY + 5, (b) =>
      pasteParagraphs(b, BODY + 2, [big, "Y"]),
    );
    expect(got).toBe(`qu${big}§Yick!brown`);
  });

  it("keeps your caret before the same letter through a huge deletion before it", () => {
    const blocks = [paragraph("abcd"), paragraph(big), paragraph("quickbrown")];
    const third = second(4) + big.length + 2;
    const got = afterRemote(blocks, third + 5, (b) =>
      b.editor.commands.deleteRange({ from: BODY + 2, to: third + 2 }),
    );
    expect(got).toBe("abick!brown");
  });
});
