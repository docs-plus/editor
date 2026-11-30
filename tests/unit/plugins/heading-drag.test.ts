import { afterEach, describe, expect, it } from "bun:test";

import { Editor, type Extension } from "@tiptap/core";

import { HeadingDrag, headingDragPluginKey } from "@/extensions/heading-drag";
import { DEFAULT_EXTENSIONS } from "@/tests/helpers/create-test-editor";

const CONTENT = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Title" }],
    },
    {
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Section A" }],
    },
    { type: "paragraph", content: [{ type: "text", text: "Content" }] },
  ],
};

let host: HTMLElement;
let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
  host.remove();
});

function mountEditor(): Editor {
  host = document.createElement("div");
  document.body.appendChild(host);
  return new Editor({
    element: host,
    content: CONTENT,
    extensions: [...DEFAULT_EXTENSIONS, HeadingDrag] as Extension[],
  });
}

describe("HeadingDrag", () => {
  it("keeps no plugin state, so edits cost it nothing", () => {
    editor = mountEditor();
    const plugin = headingDragPluginKey.get(editor.state);
    expect(plugin).toBeDefined();
    expect(plugin?.spec.state).toBeUndefined();
    expect(plugin?.spec.props?.decorations).toBeUndefined();
  });

  it("mounts one handle beside the editor and removes it on destroy", () => {
    editor = mountEditor();
    expect(host.querySelectorAll(".heading-drag-wrapper")).toHaveLength(1);
    expect(host.querySelector(".heading-drag-handle")).not.toBeNull();
    editor.destroy();
    editor = null;
    expect(host.querySelector(".heading-drag-wrapper")).toBeNull();
  });
});
