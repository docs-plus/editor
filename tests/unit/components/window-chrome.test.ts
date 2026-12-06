/**
 * P2.9a: the window's side of the native menu (`components/desktop/
 * window-chrome.ts`): intents run through the prefs write path, the menu
 * state it reports, ⌘ / Ctrl + wheel for Text size, and the Windows menu
 * keys.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

type Chrome = typeof import("@/components/desktop/window-chrome");
type Store = typeof import("@/lib/prefs/store-web");
type Announce = typeof import("@/lib/announce");

const html = document.documentElement;

async function load() {
  const chrome = await importFresh<Chrome>(
    "@/components/desktop/window-chrome",
  );
  const store: Store = await import("@/lib/prefs/store-web");
  const announce: Announce = await import("@/lib/announce");
  return { chrome, store, announce };
}

function shell() {
  const calls: string[] = [];
  return {
    calls,
    intents: {
      newDocument: () => calls.push("new"),
      quickOpen: () => calls.push("quickOpen"),
      importFiles: () => calls.push("import"),
      openLink: () => calls.push("openLink"),
      toggleSidebar: () => calls.push("sidebar"),
    },
  };
}

let stops: Array<() => void> = [];

beforeEach(() => {
  localStorage.clear();
  // A returning browser would be `classic`; the desktop starts new.
  localStorage.setItem("tinydocy-look", "new");
});

afterEach(async () => {
  for (const stop of stops) stop();
  stops = [];
  const runtime = await import("@/lib/prefs/runtime");
  runtime.startPrefsRuntime()();
  localStorage.clear();
  for (const name of [...html.attributes].map(({ name }) => name)) {
    if (name.startsWith("data-") || name === "spellcheck")
      html.removeAttribute(name);
  }
  html.removeAttribute("style");
  resetModules();
});

describe("menu intents", () => {
  it("the shell's own intents go to the shell", async () => {
    const { chrome } = await load();
    const { calls, intents } = shell();
    chrome.runMenuIntent("doc.new", intents);
    chrome.runMenuIntent("quickOpen", intents);
    chrome.runMenuIntent("sidebar.toggle", intents);
    chrome.runMenuIntent("import", intents);
    chrome.runMenuIntent("openLink", intents);
    expect(calls).toEqual([
      "new",
      "quickOpen",
      "sidebar",
      "import",
      "openLink",
    ]);
  });

  it("View › Font sets the font through the page write path", async () => {
    const { chrome, store } = await load();
    chrome.runMenuIntent("page.font.serif", shell().intents);
    expect(store.getPrefs().page).toEqual({ style: "default", font: "serif" });
    expect(chrome.menuStateOf({ hasDoc: true, sidebar: true }).pageFont).toBe(
      "serif",
    );
  });

  it("Page Width sets the width through the page write path", async () => {
    const { chrome, store } = await load();
    chrome.runMenuIntent("page.width.wide", shell().intents);
    expect(store.getPrefs().page).toEqual({ style: "default", width: "wide" });
    chrome.runMenuIntent("page.width.standard", shell().intents);
    expect(store.getPrefs().page).toEqual({ style: "default" });
  });

  it("⌘+ / ⌘− step Text size and say so; ⌘0 drops the override", async () => {
    const { chrome, store, announce } = await load();
    chrome.runMenuIntent("text.larger", shell().intents);
    expect(store.getPrefs().page).toEqual({ style: "default", size: 18 });
    expect(announce.getNotice()?.text).toBe("Text size 18 px");
    chrome.runMenuIntent("text.smaller", shell().intents);
    chrome.runMenuIntent("text.smaller", shell().intents);
    expect(store.getPrefs().page).toEqual({ style: "default", size: 14 });
    chrome.runMenuIntent("text.smaller", shell().intents);
    expect(announce.getNotice()?.text).toBe("Smallest text size");
    chrome.runMenuIntent("text.reset", shell().intents);
    expect(store.getPrefs().page).toEqual({ style: "default" });
  });

  it("⌘0 changes nothing in the previous look", async () => {
    localStorage.setItem("tinydocy-look", "classic-kept");
    const { chrome, store } = await load();
    chrome.runMenuIntent("text.reset", shell().intents);
    expect(store.getPrefs().page).toEqual({ style: "classic" });
  });

  it("Reading Mode and Spelling toggle", async () => {
    const { chrome, store } = await load();
    chrome.runMenuIntent("reading.toggle", shell().intents);
    expect(html.hasAttribute("data-reading")).toBe(true);
    chrome.runMenuIntent("reading.toggle", shell().intents);
    expect(html.hasAttribute("data-reading")).toBe(false);
    chrome.runMenuIntent("spellcheck.toggle", shell().intents);
    expect(store.getPrefs().spellcheck).toBe(false);
    expect(html.getAttribute("spellcheck")).toBe("false");
  });

  it("Simplified Toolbar flips the density without a document", async () => {
    const { chrome } = await load();
    const choices = await import("@/lib/remembered-choice");
    chrome.runMenuIntent("toolbar.simple.toggle", shell().intents);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(choices.readChoice(choices.TOOLBAR_DENSITY_CHOICE).last).toBe(
      "simple",
    );
  });
});

describe("File › Send a Copy ▸ and Print… (P2.8+)", () => {
  it("run the shell's send and print, as ⋯ › Send a Copy does", async () => {
    const { chrome } = await load();
    const calls: string[] = [];
    const intents = {
      ...shell().intents,
      sendCopy: (kind: string) => calls.push(`send:${kind}`),
      print: () => calls.push("print"),
    };
    for (const intent of [
      "sendCopy.md",
      "sendCopy.html",
      "sendCopy.tinydoc",
      "sendCopy.copyMarkdown",
      "sendCopy.share",
      "doc.print",
    ] as const)
      chrome.runMenuIntent(intent, intents);
    expect(calls).toEqual([
      "send:md",
      "send:html",
      "send:tinydoc",
      "send:copyMarkdown",
      "send:share",
      "print",
    ]);
  });

  it("the window reports whether it can export", async () => {
    const { chrome } = await load();
    expect(
      chrome.menuStateOf({ hasDoc: true, sidebar: true, canExport: true })
        .canExport,
    ).toBe(true);
    expect(chrome.menuStateOf({ hasDoc: true, sidebar: true }).canExport).toBe(
      false,
    );
  });
});

describe("Edit › Undo and Redo in a text field (#203 review)", () => {
  it("act on the focused field, not the document", async () => {
    const { chrome } = await load();
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    const commands: string[] = [];
    const original = document.execCommand;
    document.execCommand = ((command: string) => {
      commands.push(command);
      return true;
    }) as typeof document.execCommand;
    try {
      chrome.runMenuIntent("edit.undo", shell().intents);
      chrome.runMenuIntent("edit.redo", shell().intents);
    } finally {
      document.execCommand = original;
      field.remove();
    }
    expect(commands).toEqual(["undo", "redo"]);
  });

  it("a field inside the document editor is the document", async () => {
    const { chrome } = await load();
    expect(chrome.isOwnTextField(document.body)).toBe(false);
    const editor = document.createElement("div");
    editor.className = "ProseMirror";
    editor.contentEditable = "true";
    document.body.append(editor);
    expect(chrome.isOwnTextField(editor)).toBe(false);
    const area = document.createElement("textarea");
    document.body.append(area);
    expect(chrome.isOwnTextField(area)).toBe(true);
    editor.remove();
    area.remove();
  });
});

describe("menu state", () => {
  it("mirrors the prefs, the window and reading mode", async () => {
    const { chrome } = await load();
    chrome.runMenuIntent("page.width.full", shell().intents);
    chrome.runMenuIntent("text.larger", shell().intents);
    html.setAttribute("data-reading", "");
    expect(chrome.menuStateOf({ hasDoc: true, sidebar: false })).toEqual({
      hasDoc: true,
      hasSidebar: true,
      sidebar: false,
      canImport: false,
      canExport: false,
      playground: false,
      canSaveTemplate: false,
      outline: true,
      simpleToolbar: false,
      readingMode: true,
      spellcheck: true,
      pageWidth: "full",
      pageFont: "default",
      textSize: 18,
      minTextSize: 14,
      maxTextSize: 32,
    });
  });

  it("Document › Reset Playground… follows the Playground on screen (OB1)", async () => {
    const { chrome } = await load();
    expect(
      chrome.menuStateOf({ hasDoc: true, sidebar: true, playground: true })
        .playground,
    ).toBe(true);
    let asked = 0;
    chrome.runMenuIntent("playground.reset", {
      ...shell().intents,
      resetPlayground: () => {
        asked += 1;
      },
    });
    expect(asked).toBe(1);
  });

  it("the previous look checks no width and shows 15 px", async () => {
    localStorage.setItem("tinydocy-look", "classic-kept");
    const { chrome } = await load();
    const state = chrome.menuStateOf({ hasDoc: false, sidebar: true });
    expect(state.pageWidth).toBeUndefined();
    expect(state.textSize).toBe(15);
  });
});

describe("⌘ / Ctrl + wheel (UX §2.3)", () => {
  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent("wheel", { cancelable: true, ...init });
    // happy-dom's WheelEvent drops the modifier keys of its init.
    for (const name of ["ctrlKey", "metaKey"] as const)
      Object.defineProperty(event, name, { value: init[name] ?? false });
    window.dispatchEvent(event);
    return event;
  };

  it("steps Text size once per 150 ms, and never zooms the page", async () => {
    const { chrome, store } = await load();
    let now = 1000;
    stops.push(chrome.installWheelTextSize(() => now));
    const first = wheel({ ctrlKey: true, deltaY: -10 });
    expect(first.defaultPrevented).toBe(true);
    wheel({ ctrlKey: true, deltaY: -10 });
    expect(chrome.currentTextSize()).toBe(18);
    now += chrome.WHEEL_STEP_MS;
    wheel({ metaKey: true, deltaY: 10 });
    expect(chrome.currentTextSize()).toBe(16);
    expect(store.getPrefs().page).toEqual({ style: "default" });
  });

  it("leaves a plain wheel alone", async () => {
    const { chrome } = await load();
    stops.push(chrome.installWheelTextSize(() => 0));
    const event = wheel({ deltaY: -10 });
    expect(event.defaultPrevented).toBe(false);
    expect(chrome.currentTextSize()).toBe(16);
  });
});

describe("Windows menu keys (UX §2.1)", () => {
  const key = (type: "keydown" | "keyup", init: KeyboardEventInit) =>
    window.dispatchEvent(
      new KeyboardEvent(type, { cancelable: true, ...init }),
    );

  it("Alt alone and F10 open the menu; AltGr and Alt+key don't", async () => {
    const { chrome } = await load();
    let opened = 0;
    stops.push(chrome.installMenuKeys(() => (opened += 1)));
    key("keydown", { key: "Alt", altKey: true });
    key("keyup", { key: "Alt" });
    expect(opened).toBe(1);
    key("keydown", { key: "F10" });
    expect(opened).toBe(2);
    // AltGr arrives as Ctrl+Alt.
    key("keydown", { key: "Alt", altKey: true, ctrlKey: true });
    key("keyup", { key: "Alt" });
    // Alt+F is a shortcut, not a lone Alt.
    key("keydown", { key: "Alt", altKey: true });
    key("keydown", { key: "f", altKey: true });
    key("keyup", { key: "Alt" });
    expect(opened).toBe(2);
  });
});

describe("window title (UX §2.1)", () => {
  it("is the title on macOS and names the app elsewhere", async () => {
    const { chrome } = await load();
    expect(chrome.windowTitle("Q4 plan", "darwin")).toBe("Q4 plan");
    expect(chrome.windowTitle("Q4 plan", "win32")).toBe("Q4 plan – TinyDocy");
    expect(chrome.windowTitle("  ", "linux")).toBe("Untitled – TinyDocy");
  });
});
