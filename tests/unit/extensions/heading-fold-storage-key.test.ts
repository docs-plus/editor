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
});

describe("TinyDocy's fold storage key", () => {
  it("stays `tinydocy-folds-<documentId>`, so stored folds keep loading", () => {
    const ydoc = new Y.Doc();
    const extensions = buildDocumentEditorExtensions({
      documentId: "doc",
      ydoc,
      awareness: new Awareness(ydoc),
      getProvider: () => null,
      canWrite: () => true,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    }) as Extension[];
    const headingFold = extensions.find((ext) => ext.name === "headingFold");
    expect(headingFold?.options).toMatchObject({
      documentId: "doc",
      storageKeyPrefix: "tinydocy-folds-",
    });
  });
});
