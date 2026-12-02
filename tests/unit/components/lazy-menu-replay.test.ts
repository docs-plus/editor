import { afterEach, describe, expect, it } from "bun:test";

import { replayHeldKeys } from "@/components/smart-toolbar/lazy-menu";

/** A focusable element that records the keys it receives. */
function target(tag: string, parent: HTMLElement = document.body) {
  const element = document.createElement(tag);
  element.tabIndex = 0;
  const keys: string[] = [];
  element.addEventListener("keydown", (event) => keys.push(event.key));
  parent.append(element);
  return { element, keys };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("replayHeldKeys (keys held while the menu chunk loads)", () => {
  it("sends the held keys to the open menu's focused item", async () => {
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    const item = target("div", menu);
    item.element.focus();
    await replayHeldKeys([{ key: "ArrowDown" }, { key: "ArrowDown" }]);
    expect(item.keys).toEqual(["ArrowDown", "ArrowDown"]);
  });

  it("never types them into the document when the menu never takes focus", async () => {
    const editor = target("div");
    editor.element.contentEditable = "true";
    editor.element.focus();
    await replayHeldKeys([
      { key: "ArrowDown" },
      { key: "ArrowDown" },
      { key: "Enter" },
    ]);
    expect(editor.keys).toEqual([]);
  });

  it("drops the rest once focus leaves the menu", async () => {
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    const item = target("div", menu);
    const editor = target("div");
    // Enter picks the item: the menu closes and focus returns to the text.
    item.element.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      menu.setAttribute("data-closed", "");
      editor.element.focus();
    });
    item.element.focus();
    await replayHeldKeys([{ key: "Enter" }, { key: "ArrowDown" }]);
    expect(item.keys).toEqual(["Enter"]);
    expect(editor.keys).toEqual([]);
  });

  it("never sends them into another menu opened meanwhile", async () => {
    const menu = (): HTMLElement => {
      const element = document.createElement("div");
      element.setAttribute("role", "menu");
      document.body.append(element);
      return element;
    };
    const first = menu();
    const second = menu();
    const firstItem = target("div", first);
    const secondItem = target("div", second);
    // The first key moves focus to another menu (a click on its trigger).
    firstItem.element.addEventListener("keydown", () =>
      secondItem.element.focus(),
    );
    firstItem.element.focus();
    await replayHeldKeys([{ key: "ArrowDown" }, { key: "Enter" }]);
    expect(firstItem.keys).toEqual(["ArrowDown"]);
    expect(secondItem.keys).toEqual([]);
  });
});
