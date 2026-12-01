import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { jsonToYDoc, yDocToJSON } from "@/lib/headless/headless-schema";
import { restoreVersion } from "@/lib/import/restore-version";

const doc = (title: string, ...paragraphs: string[]) => ({
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: title }],
    },
    ...paragraphs.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  ],
});

const texts = (ydoc: Y.Doc) =>
  (yDocToJSON(ydoc).content ?? []).map((node) =>
    (node.content ?? []).map((child) => child.text).join(""),
  );

describe("restoreVersion", () => {
  it("makes the open document the backup's content in one undoable edit", () => {
    const current = jsonToYDoc(doc("Q4 plan", "Today's text", "More"));
    const backup = Y.encodeStateAsUpdate(
      jsonToYDoc(doc("Q4 plan", "Old text")),
    );
    const origin = { editor: true };
    const undo = new Y.UndoManager(current.getXmlFragment("default"), {
      trackedOrigins: new Set([origin]),
    });
    const comments = current.getMap("comments");
    current.transact(() => comments.set("c1", "kept"), "other");

    restoreVersion(current, backup, origin);
    expect(texts(current)).toEqual(["Q4 plan", "Old text"]);
    expect(comments.get("c1")).toBe("kept");
    expect(undo.undoStack).toHaveLength(1);

    undo.undo();
    expect(texts(current)).toEqual(["Q4 plan", "Today's text", "More"]);
  });

  it("changes nothing when the backup can't be read with this schema", () => {
    const current = jsonToYDoc(doc("Keep", "me"));
    const alien = new Y.Doc();
    const fragment = alien.getXmlFragment("default");
    fragment.insert(0, [new Y.XmlElement("futureNode")]);
    const before = Y.encodeStateVector(current);
    expect(() =>
      restoreVersion(current, Y.encodeStateAsUpdate(alien), "x"),
    ).toThrow();
    expect(Y.encodeStateVector(current)).toEqual(before);
  });
});
