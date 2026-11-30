import { afterEach, describe, expect, it, mock } from "bun:test";

import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { Editor } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";

import {
  removeLinkAt,
  replaceLinkText,
  returningFocus,
} from "@/lib/links/link-edits";

/**
 * The card's edits act on the link it was opened for, found from its
 * anchor when the action runs, so edits made while the card was open
 * (collaborators, the writer) never send it to the wrong place; a link
 * that is gone answers false. And focus in the card returns to the editor.
 */
const HREF = `tinydocy:doc/${"a".repeat(32)}`;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) {
    editor.view.dom.parentElement?.remove();
    editor.destroy();
  }
});

function setup() {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: [Document, Paragraph, Text, Hyperlink],
    content: `<p>See <a href="${HREF}">budget</a> now</p>`,
  });
  editors.push(editor);
  const link = () => {
    const anchor = editor.view.dom.querySelector("a");
    if (!anchor) throw new Error("no link");
    return anchor;
  };
  return { editor, link: link() };
}

describe("edits arriving while a card is open", () => {
  it("text typed before the link: the link's own text is replaced", () => {
    const { editor, link } = setup();
    editor.commands.insertContentAt(1, "Please ");
    expect(replaceLinkText(editor, link, "Q4 budget")).toBe(true);
    expect(editor.getText()).toBe("Please See Q4 budget now");
    expect(editor.view.dom.querySelector("a")?.textContent).toBe("Q4 budget");
  });

  it("a new paragraph above: the link is still found and removed", () => {
    const { editor, link } = setup();
    editor.commands.insertContentAt(0, "<p>Above</p>");
    expect(removeLinkAt(editor, link)).toBe(true);
    expect(editor.getText({ blockSeparator: "|" })).toBe(
      "Above|See budget now",
    );
    expect(editor.view.dom.querySelector("a")).toBeNull();
  });

  it("the link deleted: nothing changes and the edit says so", () => {
    const { editor, link } = setup();
    editor.commands.setContent("<p>Gone</p>");
    const before = editor.getJSON();
    expect(replaceLinkText(editor, link, "Q4 budget")).toBe(false);
    expect(removeLinkAt(editor, link)).toBe(false);
    expect(editor.getJSON()).toEqual(before);
  });
});

describe("returningFocus", () => {
  it("gives focus in the card back to the editor", async () => {
    const { editor } = setup();
    const card = document.createElement("div");
    const button = document.createElement("button");
    card.append(button);
    document.body.append(card);
    button.focus();
    const focus = mock(() => {});
    editor.view.focus = focus;
    await returningFocus(card, editor, () => card.remove());
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("leaves focus the action moved, or never held", async () => {
    const { editor } = setup();
    const card = document.createElement("div");
    const inCard = document.createElement("button");
    const elsewhere = document.createElement("button");
    card.append(inCard);
    document.body.append(card, elsewhere);
    const focus = mock(() => {});
    editor.view.focus = focus;
    inCard.focus();
    await returningFocus(card, editor, () => elsewhere.focus());
    elsewhere.blur();
    await returningFocus(card, editor, () => {});
    expect(focus).not.toHaveBeenCalled();
    card.remove();
    elsewhere.remove();
  });
});
