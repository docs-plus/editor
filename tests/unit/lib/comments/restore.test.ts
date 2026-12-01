/**
 * Version restore and comments (comments design C8, §6.4; P4.8 and P2.9b's
 * Restore This Version): a restore is one forward edit of the document
 * fragment. It never writes the comments map, and a thread whose text the
 * restored version still has stays attached.
 */
import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { createHarnessClient } from "../../../helpers/comment-harness";

const version = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Title" }],
    },
    {
      type: "paragraph",
      content: [{ type: "text", text: "alpha beta gamma" }],
    },
    {
      type: "paragraph",
      content: [{ type: "text", text: "A line the version had" }],
    },
  ],
};

describe("restoring a version keeps comments (C8)", () => {
  it("leaves the comments map alone and keeps unchanged text's threads", () => {
    const client = createHarnessClient();
    const tid = client.createThread({ from: 14, to: 18 }, "On beta");
    if (!tid) throw new Error("no thread");
    // Edits since the version: a word the thread doesn't cover.
    client.apply(client.state.tr.insertText(" delta", 24));
    const before = Y.encodeStateVector(client.doc);
    const keys = new Map(client.store.map.entries());

    let commentWrites = 0;
    client.store.map.observe(() => {
      commentWrites++;
    });
    const restored = client.state.schema.nodeFromJSON(version);
    client.apply(
      client.state.tr.replaceWith(
        0,
        client.state.doc.content.size,
        restored.content,
      ),
    );

    expect(Y.encodeStateVector(client.doc)).not.toEqual(before);
    expect(commentWrites).toBe(0);
    expect(new Map(client.store.map.entries())).toEqual(keys);
    const range = client.resolve(tid);
    expect(range).not.toBeNull();
    if (range)
      expect(client.state.doc.textBetween(range.from, range.to)).toBe("beta");
  });
});
