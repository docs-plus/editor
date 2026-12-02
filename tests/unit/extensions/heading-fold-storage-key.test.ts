import { afterEach, describe, expect, it } from "bun:test";

import type { Editor, Extension, JSONContent } from "@tiptap/core";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { HeadingFold, headingFoldPluginKey } from "@/extensions/heading-fold";
import {
  createTestEditor,
  DEFAULT_EXTENSIONS,
} from "@/tests/helpers/create-test-editor";

const DOC: JSONContent = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1, "data-toc-id": "title", id: "title" },
      content: [{ type: "text", text: "Title" }],
    },
    {
      type: "heading",
      attrs: { level: 2, "data-toc-id": "a", id: "a" },
      content: [{ type: "text", text: "A" }],
    },
    { type: "paragraph", content: [{ type: "text", text: "body" }] },
  ],
};

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
  localStorage.clear();
});

function editorWithFold(fold: Extension): Editor {
  return createTestEditor({
    content: DOC,
    extensions: DEFAULT_EXTENSIONS.map((ext) =>
      ext.name === "headingFold" ? fold : ext,
    ),
  });
}

const folded = (e: Editor) => [
  ...(headingFoldPluginKey.getState(e.state)?.foldedIds ?? []),
];

function fold(e: Editor, ids: string[]) {
  e.view.dispatch(
    e.state.tr.setMeta(headingFoldPluginKey, {
      type: "set",
      ids: new Set(ids),
    }),
  );
}

describe("HeadingFold storageKeyPrefix", () => {
  it("defaults to an app-neutral prefix", () => {
    expect(HeadingFold.options.storageKeyPrefix).toBe("heading-folds-");
    editor = editorWithFold(HeadingFold.configure({ documentId: "doc" }));
    fold(editor, ["a"]);
    expect(localStorage.getItem("heading-folds-doc")).toBe('["a"]');
  });

  it("loads and saves folds under the configured prefix", () => {
    localStorage.setItem("app-folds-doc", '["a"]');
    editor = editorWithFold(
      HeadingFold.configure({
        documentId: "doc",
        storageKeyPrefix: "app-folds-",
      }),
    );
    expect(folded(editor)).toEqual(["a"]);
    fold(editor, []);
    expect(localStorage.getItem("app-folds-doc")).toBeNull();
    expect(localStorage.getItem("heading-folds-doc")).toBeNull();
  });

  it("null keeps folds in memory and never touches localStorage", () => {
    localStorage.setItem("heading-folds-doc", '["a"]');
    editor = editorWithFold(
      HeadingFold.configure({ documentId: "doc", storageKeyPrefix: null }),
    );
    expect(folded(editor)).toEqual([]);
    fold(editor, ["a"]);
    expect(folded(editor)).toEqual(["a"]);
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem("heading-folds-doc")).toBe('["a"]');
  });
});

describe("TinyDocy's fold storage key", () => {
  // Destroying the Y.Doc destroys its Awareness too. A live Awareness keeps
  // its outdated-state interval running after this file, and in a serial
  // `bun test` run that delayed setImmediate in later files by up to a
  // second (copy-library.test.ts timed out).
  const docs: Y.Doc[] = [];
  afterEach(() => {
    for (const doc of docs.splice(0)) doc.destroy();
  });

  const foldOptions = (documentId: string) => {
    const ydoc = new Y.Doc();
    docs.push(ydoc);
    const extensions = buildDocumentEditorExtensions({
      documentId,
      ydoc,
      awareness: new Awareness(ydoc),
      getProvider: () => null,
      canWrite: () => true,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    }) as Extension[];
    return extensions.find((ext) => ext.name === "headingFold")?.options;
  };

  it("is null for a live share: /s/ stores no folds (P4.3)", () => {
    expect(
      foldOptions("share:7f3a2c1e-9b4d-4e8f-a1b2-c3d4e5f6a7b8"),
    ).toMatchObject({ storageKeyPrefix: null });
  });

  it("stays `tinydocy-folds-<documentId>`, so stored folds keep loading", () => {
    expect(foldOptions("doc")).toMatchObject({
      documentId: "doc",
      storageKeyPrefix: "tinydocy-folds-",
    });
  });
});
