import { afterEach, describe, expect, it } from "bun:test";

import { Hyperlink } from "@docs.plus/extension-hyperlink";
import type * as Y from "yjs";

import { isAllowedLinkUri } from "@/lib/links/link-host";
import { createLinkPicker } from "@/lib/links/link-picker";
import type { DocumentEntry } from "@/lib/platform/document-index";
import {
  type CollabEditorFixture,
  createCollabEditor,
} from "@/tests/helpers/collab-editor";

/**
 * A ⌘K pick is one undo step (search-linking §4.2, #256 review): typing
 * right before and after it stays separate in Yjs's undo, and a
 * collaborator's edit is never undone.
 */
const KEY = "0123456789abcdef0123456789abcdef";
const DOCS: DocumentEntry[] = [
  { id: "d-budget", title: "Q4 budget", createdAt: 1, linkKey: KEY },
];

let fixtures: CollabEditorFixture[] = [];
afterEach(() => {
  for (const fixture of fixtures) fixture.destroy();
  fixtures = [];
  document.body.replaceChildren();
});

function setup() {
  const fixture = createCollabEditor({
    extensions: [
      Hyperlink.configure({ isAllowedUri: (uri) => isAllowedLinkUri(uri) }),
    ],
  });
  fixtures.push(fixture);
  const { editor } = fixture;
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  const type = (text: string) => {
    for (const char of text)
      editor.view.dispatch(editor.state.tr.insertText(char));
  };
  const pick = (query: string) => {
    const root = createLinkPicker(
      { editor, extensionName: "hyperlink", attributes: {} },
      {
        getLibrary: () => ({ items: DOCS, folders: [] }),
        currentDocId: () => null,
        announce: () => {},
      },
    );
    document.body.append(root);
    const input = root.querySelector("input") as HTMLInputElement;
    input.value = query;
    input.dispatchEvent(new Event("input"));
    root
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
    root.remove();
  };
  const text = () => editor.state.doc.lastChild?.textContent;
  const linked = () => {
    let out = "";
    editor.state.doc.descendants((node) => {
      if (node.marks.some((mark) => mark.type.name === "hyperlink"))
        out += node.text;
    });
    return out;
  };
  return { fixture, editor, type, pick, text, linked };
}

describe("a pick is one undo step", () => {
  it("undoes the typing after it, then the link, and keeps the typing before it", () => {
    const { editor, type, pick, text, linked } = setup();
    type("a");
    pick("q4");
    type("b");
    expect(text()).toBe("hello worldaQ4 budgetb");
    expect(linked()).toBe("Q4 budget");

    editor.commands.undo();
    expect(text()).toBe("hello worldaQ4 budget");
    editor.commands.undo();
    expect(text()).toBe("hello worlda");
    expect(linked()).toBe("");
  });

  it("never undoes a collaborator's edit", () => {
    const { fixture, editor, pick, text } = setup();
    pick("q4");
    fixture.remote((fragment) => {
      const first = fragment.get(1) as Y.XmlElement;
      (first.get(0) as Y.XmlText).insert(0, ">> ");
    });
    expect(text()).toBe(">> hello worldQ4 budget");
    editor.commands.undo();
    expect(text()).toBe(">> hello world");
  });
});
