import { afterEach, describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { FastTableOfContents } from "@/extensions/table-of-contents/fast-table-of-contents";
import { squattedClock } from "@/lib/sync/overlap-verify";

import {
  type CollabEditorFixture,
  createCollabEditor,
} from "../../helpers/collab-editor";
import { randInt, seededRng } from "../../helpers/comment-fuzz-ops";

/**
 * Two windows typing first into one empty paragraph (#436). Each window's
 * first keystroke adds a Yjs text to the paragraph, so it holds two, which
 * ProseMirror joins into one text node. y-tiptap then rewrote the first
 * Yjs text with all of it and deleted the second on the next local edit,
 * and the window that owned the second merged it into the first and
 * deleted it on the next remote one: keystrokes still landing in a deleted
 * text were lost or doubled, and a caret anchored there jumped
 * (`patches/@tiptap%2Fy-tiptap@3.3.1.patch`, `alignTextRuns`).
 *
 * Each window here has its own server, and the wire between the two
 * servers carries updates only on `cross`, both ways at once, so the two
 * windows' updates cross as they do on a real network.
 */

const SCHEMA = (() => {
  const probe = createCollabEditor();
  const { schema } = probe;
  probe.destroy();
  return schema;
})();

const SEED: JSONContent = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Race" }],
    },
    { type: "paragraph" },
  ],
};

/**
 * Each window's word. They share no letter: y-tiptap writes a keystroke by
 * diffing the text, so a letter typed next to the same letter can land on
 * the other side of it, which orders it differently against a crossing
 * keystroke (nothing is lost; any two windows typing at one spot).
 */
const WORDS = ["quick", "brown"] as const;

interface Sites {
  a: CollabEditorFixture;
  b: CollabEditorFixture;
  /** Sends what each server has to the other, both ways at once. */
  cross(): void;
}

const open: CollabEditorFixture[] = [];

function twoSites(): Sites {
  const origin = prosemirrorJSONToYDoc(SCHEMA, SEED, "default");
  const servers = [new Y.Doc(), new Y.Doc()];
  for (const server of servers) {
    Y.applyUpdate(server, Y.encodeStateAsUpdate(origin));
  }
  const [a, b] = servers.map((server) => createCollabEditor({ server }));
  open.push(a, b);
  for (const site of [a, b]) {
    // The caret into the empty paragraph, past the title.
    const title = site.editor.state.doc.child(0);
    site.editor.commands.setTextSelection(title.nodeSize + 1);
  }
  const [sa, sb] = servers;
  return {
    a,
    b,
    cross: () => {
      const toB = Y.encodeStateAsUpdate(sa, Y.encodeStateVector(sb));
      const toA = Y.encodeStateAsUpdate(sb, Y.encodeStateVector(sa));
      Y.applyUpdate(sb, toB, "wire");
      Y.applyUpdate(sa, toA, "wire");
    },
  };
}

/** One keystroke at the caret, as typing makes it. */
const press = (site: CollabEditorFixture, char: string) =>
  site.editor.commands.insertContent(char);

/** Both windows type their word a letter each, crossing after each pair. */
function typeCrossing(sites: Sites, { crossEach = true } = {}): void {
  for (let i = 0; i < WORDS[0].length; i += 1) {
    press(sites.a, WORDS[0][i]);
    press(sites.b, WORDS[1][i]);
    if (crossEach) sites.cross();
  }
}

const body = (site: CollabEditorFixture) =>
  site.editor.state.doc.child(1).toJSON() as JSONContent;
const bodyText = (site: CollabEditorFixture) =>
  site.editor.state.doc.child(1).textContent;

/** `text` is `a` and `b` interleaved, each in its own order. */
function isInterleaving(text: string, a: string, b: string): boolean {
  if (text.length !== a.length + b.length) return false;
  // reach[j]: text[0, i + j) interleaves a[0, i) and b[0, j).
  let reach = Array.from(
    { length: b.length + 1 },
    (_, j) => text.slice(0, j) === b.slice(0, j),
  );
  for (let i = 1; i <= a.length; i += 1) {
    const next = [reach[0] && text[i - 1] === a[i - 1]];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] =
        (reach[j] && text[i + j - 1] === a[i - 1]) ||
        (next[j - 1] && text[i + j - 1] === b[j - 1]);
    }
    reach = next;
  }
  return reach[b.length];
}

/** Both windows and both Yjs copies hold the same body. */
function expectConverged({ a, b, cross }: Sites): void {
  cross();
  cross();
  expect(body(a)).toEqual(body(b));
  expect(a.fragment.toString()).toBe(b.fragment.toString());
  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);
}

afterEach(() => {
  for (const site of open.splice(0)) site.destroy();
});

describe("two windows typing first into one empty paragraph", () => {
  it("keep both words whole when every keystroke crosses the other's", () => {
    const sites = twoSites();
    typeCrossing(sites);
    expectConverged(sites);
    expect([WORDS.join(""), WORDS[1] + WORDS[0]]).toContain(bodyText(sites.a));
  });

  it("lose and double no keystroke on any schedule of keystrokes and crossings", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const rng = seededRng(seed);
      const sites = twoSites();
      const typed = [0, 0];
      while (typed[0] < WORDS[0].length || typed[1] < WORDS[1].length) {
        const side = randInt(rng, 0, 2);
        if (side === 2) {
          sites.cross();
          continue;
        }
        if (typed[side] === WORDS[side].length) continue;
        press(side === 0 ? sites.a : sites.b, WORDS[side][typed[side]]);
        typed[side] += 1;
      }
      expectConverged(sites);
      // A window that saw the other's first letters before typing types
      // after them, so the words may interleave; no letter is lost or
      // doubled, and each word keeps its order.
      const text = bodyText(sites.a);
      expect({ seed, text, ok: isInterleaving(text, ...WORDS) }).toEqual({
        seed,
        text,
        ok: true,
      });
      for (const site of open.splice(0)) site.destroy();
    }
    // 300 schedules: under 1 s alone, past bun's 5 s default when CI runs
    // the unit files in parallel. Work-bound, not a time budget.
  }, 30_000);

  it("keep both words whole, and one window's marks on its own word", () => {
    const sites = twoSites();
    sites.a.editor.commands.setMark("bold");
    typeCrossing(sites);
    expectConverged(sites);
    const bold = (body(sites.b).content ?? [])
      .filter((node) => node.marks?.some((mark) => mark.type === "bold"))
      .map((node) => node.text)
      .join("");
    expect(bold).toBe(WORDS[0]);
    expect([WORDS.join(""), WORDS[1] + WORDS[0]]).toContain(bodyText(sites.a));
  });

  it("replace text that spans both windows' words, and keep what crosses it", () => {
    const sites = twoSites();
    typeCrossing(sites, { crossEach: false });
    // One crossing: the paragraph holds both windows' texts, and the edit
    // below crosses the other window's next keystroke.
    sites.cross();

    // A replaces the whole body with "x" while B types on after its word.
    const { a, b } = sites;
    const start = a.editor.state.doc.child(0).nodeSize + 1;
    a.editor.commands.setTextSelection({ from: start, to: start + 10 });
    press(a, "x");
    press(b, "!");
    expectConverged(sites);
    const replaced = bodyText(a);
    expect(["x!", "!x"]).toContain(replaced);

    // Later edits from either side still land where the caret is.
    a.editor.commands.setTextSelection(start + replaced.indexOf("x") + 1);
    press(a, "y");
    sites.cross();
    b.editor.commands.setTextSelection(start);
    press(b, ">");
    expectConverged(sites);
    expect(bodyText(a)).toBe(`>${replaced.replace("x", "xy")}`);
  });

  it("keep a keystroke that crosses clearing both windows' words", () => {
    const sites = twoSites();
    typeCrossing(sites, { crossEach: false });
    // One crossing: the paragraph holds both windows' texts, and the edit
    // below crosses the other window's next keystroke.
    sites.cross();

    // A empties the paragraph while B types on after its word.
    const { a, b } = sites;
    const start = a.editor.state.doc.child(0).nodeSize + 1;
    a.editor.commands.setTextSelection({ from: start, to: start + 10 });
    a.editor.commands.deleteSelection();
    press(b, "!");
    expectConverged(sites);
    expect(bodyText(a)).toBe("!");

    // Later edits from either side still land where the caret is.
    a.editor.commands.setTextSelection(start);
    press(a, ">");
    sites.cross();
    b.editor.commands.setTextSelection(start + 2);
    press(b, "?");
    expectConverged(sites);
    expect(bodyText(a)).toBe(">!?");
  });

  it("split no surrogate pair between the two windows' texts", () => {
    const sites = twoSites();
    for (const [a, b] of [
      ["😀", "é"],
      ["👍🏽", "🎉"],
      ["x", "🙂"],
    ]) {
      press(sites.a, a);
      press(sites.b, b);
      sites.cross();
    }
    expectConverged(sites);
    expect(["😀👍🏽xé🎉🙂", "é🎉🙂😀👍🏽x"]).toContain(bodyText(sites.a));
  });
});

describe("two windows' first edits racing for the title's id (#444)", () => {
  /**
   * Each window's first keystroke also gives the title its id (`id` and
   * `data-toc-id`, two map entries at the window's first clocks). Hocus
   * takes the window with the higher client id first, so the other's
   * entries lose as they land and are collected; what one turn broadcasts
   * goes out as one merged frame, which brings the losing window both the
   * winning entries and its own, collected, before it saw the winner's.
   * The live race hit this about 1 run in 10 (#441); here it is forced.
   */
  it("the window whose id write lost takes the broadcast for no squat, and shows each letter once", () => {
    const schemaOf = createCollabEditor({ extensions: [FastTableOfContents] });
    const { schema } = schemaOf;
    schemaOf.destroy();
    const origin = prosemirrorJSONToYDoc(schema, SEED, "default");
    const [hocus, ...servers] = [0, 1, 2].map(() => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(origin));
      return doc;
    });
    const sites = servers.map((server) =>
      createCollabEditor({ server, extensions: [FastTableOfContents] }),
    );
    open.push(...sites);
    const first = sites.map((site, index) => {
      const title = site.editor.state.doc.child(0);
      site.editor.commands.setTextSelection(title.nodeSize + 1);
      const sent: Uint8Array[] = [];
      const listen = (update: Uint8Array) => sent.push(update);
      servers[index].on("update", listen);
      press(site, WORDS[index][0]);
      servers[index].off("update", listen);
      return Y.mergeUpdates(sent);
    });
    const id = (index: number) => sites[index].client.clientID;
    const [winner, loser] = id(0) > id(1) ? [0, 1] : [1, 0];
    // The title id went in with the first keystroke.
    expect(sites[loser].editor.state.doc.child(0).attrs.id).toBeString();

    const broadcast: Uint8Array[] = [];
    hocus.on("update", (update: Uint8Array) => broadcast.push(update));
    Y.applyUpdate(hocus, first[winner]);
    Y.applyUpdate(hocus, first[loser]);
    const frame = Y.mergeUpdates(broadcast);

    const own = sites[loser].client;
    expect(squattedClock(own, frame, new Map())).toBeNull();
    Y.applyUpdate(servers[loser], frame, "wire");
    expect(own.clientID).toBe(id(loser));
    expect(bodyText(sites[loser])).toHaveLength(2);
    expect(new Set(bodyText(sites[loser]))).toEqual(
      new Set([WORDS[0][0], WORDS[1][0]]),
    );
    expect(sites[loser].editor.state.doc.child(0).attrs.id).toBe(
      sites[winner].editor.state.doc.child(0).attrs.id,
    );
  });
});
