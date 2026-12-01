/**
 * P2.9a: the native menu per platform (UX §2.3, §2.4, §4.6; preferences
 * design §4.5, C2). The template is data, so every OS is checked here.
 */
import { describe, expect, test } from "bun:test";

import type { MenuItemConstructorOptions } from "electron";

import {
  buildMenuTemplate,
  type MenuPlatform,
} from "@/desktop/main/menu-template";
import { calls, events } from "@/desktop/shared/ipc-contract";
import {
  MENU_INTENTS,
  type MenuIntent,
  type MenuState,
} from "@/desktop/shared/menu-intents";
import { type AppKeyId, appKeyCombo, toAccelerator } from "@/lib/app-keymap";

type Item = MenuItemConstructorOptions;

function build(
  platform: MenuPlatform,
  state: MenuState = {},
  updateReady = false,
  sharing = false,
) {
  const sent: MenuIntent[] = [];
  const opened: string[] = [];
  let windows = 0;
  const template = buildMenuTemplate({
    platform,
    state,
    send: (intent) => sent.push(intent),
    newWindow: () => {
      windows += 1;
    },
    openHelp: () => opened.push("help"),
    openWhatsNew: () => opened.push("whatsNew"),
    reportProblem: () => opened.push("report"),
    showAbout: () => opened.push("about"),
    openSettings: () => opened.push("settings"),
    checkForUpdates: () => opened.push("update.check"),
    restartToUpdate: () => opened.push("update.restart"),
    updateReady,
    sharing,
  });
  return { template, sent, opened, windows: () => windows };
}

/** Every item, depth first. */
function flatten(items: readonly Item[]): Item[] {
  return items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? flatten(item.submenu as Item[]) : []),
  ]);
}

const byId = (items: readonly Item[], id: string) =>
  flatten(items).find((item) => item.id === id);

const click = (item: Item | undefined) =>
  (item?.click as unknown as () => void)?.();

const titles = (items: readonly Item[]) =>
  items.map((item) => item.label ?? item.role);

describe("menu order (UX §2.4)", () => {
  test("macOS: app menu, File, Edit, View, Document, Window, Help", () => {
    expect(titles(build("darwin").template)).toEqual([
      "appMenu",
      "File",
      "Edit",
      "View",
      "Document",
      "windowMenu",
      "help",
    ]);
  });

  test("Windows and Linux leave out the app menu; Quit moves to File", () => {
    for (const platform of ["win32", "linux"] as const) {
      const { template } = build(platform);
      expect(titles(template)).toEqual([
        "File",
        "Edit",
        "View",
        "Document",
        "Window",
        "help",
      ]);
      const file = flatten([template[0]]);
      expect(file.some((item) => item.role === "quit")).toBe(true);
      expect(byId(template, "help.about")).toBeDefined();
    }
  });
});

describe("updates (P3.3, UX §2.4, §5.7)", () => {
  test("macOS: Check for Updates… follows About in the app menu", () => {
    const { template, opened } = build("darwin");
    const appMenu = (template[0].submenu as Item[]).map(
      (item) => item.id ?? item.role ?? item.type,
    );
    expect(appMenu.slice(0, 3)).toEqual(["about", "update.check", "separator"]);
    expect(byId(template, "update.restart")).toBeUndefined();
    click(byId(template, "update.check"));
    expect(opened).toEqual(["update.check"]);
  });

  test("Windows and Linux: Help › Check for updates…, before About", () => {
    for (const platform of ["win32", "linux"] as const) {
      const { template } = build(platform);
      const help = (template[template.length - 1].submenu as Item[]).map(
        (item) => item.id ?? item.type,
      );
      expect(help).toEqual([
        "help.open",
        "help.whatsNew",
        "shortcuts.open",
        "separator",
        "help.report",
        "separator",
        "update.check",
        "separator",
        "help.about",
      ]);
      expect(byId(template, "update.check")?.label).toBe("Check for updates…");
    }
  });

  test("Restart to Update… appears once an update is ready", () => {
    const mac = build("darwin", {}, true);
    expect(byId(mac.template, "update.restart")?.label).toBe(
      "Restart to Update…",
    );
    click(byId(mac.template, "update.restart"));
    expect(mac.opened).toEqual(["update.restart"]);
    const win = build("win32", {}, true);
    expect(byId(win.template, "update.restart")?.label).toBe(
      "Restart to update…",
    );
  });
});

describe("Document menu (OB1)", () => {
  test.each(["darwin", "win32", "linux"] as const)(
    "%s: Reset Playground… works only while the Playground is shown",
    (platform) => {
      const off = byId(build(platform).template, "playground.reset");
      expect(off?.label).toBe("Reset Playground…");
      expect(off?.enabled).toBe(false);
      const on = build(platform, { playground: true });
      const item = byId(on.template, "playground.reset");
      expect(item?.enabled).toBe(true);
      click(item);
      expect(on.sent).toEqual(["playground.reset"]);
    },
  );
});

describe("one source for keys (OB2, lib/app-keymap.ts)", () => {
  test.each(["darwin", "win32", "linux"] as const)(
    "%s: every keymap entry with a menu item shows the keymap's key",
    (platform) => {
      const mac = platform === "darwin";
      const { template } = build(platform);
      const ids: Record<string, string> = {
        "doc.new": "doc.new",
        "window.new": "window.new",
        quickOpen: "quickOpen",
        import: "import",
        "sidebar.toggle": "sidebar.toggle",
        "text.larger": "text.larger",
        "text.smaller": "text.smaller",
        "text.reset": "text.reset",
        "reading.toggle": "reading.toggle",
        "settings.open": "settings.open",
        "shortcuts.open": "shortcuts.open",
      };
      for (const [keyId, menuId] of Object.entries(ids)) {
        const combo = appKeyCombo(keyId as AppKeyId, mac);
        expect(byId(template, menuId)?.accelerator).toBe(
          combo ? toAccelerator(combo) : undefined,
        );
      }
    },
  );

  test("Help › Keyboard Shortcuts shows ⌘/ and sends its intent", () => {
    const { template, sent } = build("darwin");
    const item = byId(template, "shortcuts.open");
    expect(item?.label).toBe("Keyboard Shortcuts");
    expect(item?.accelerator).toBe("CmdOrCtrl+/");
    expect(item?.registerAccelerator).toBe(false);
    click(item);
    expect(sent).toEqual(["shortcuts.open"]);
    expect(byId(build("win32").template, "shortcuts.open")?.label).toBe(
      "Keyboard shortcuts",
    );
  });
});

describe("browser-isms stay out (UX §2.3)", () => {
  test.each(["darwin", "win32", "linux"] as const)(
    "%s has no reload, DevTools, zoom or native undo",
    (platform) => {
      const roles = flatten(build(platform).template).map((item) => item.role);
      for (const role of [
        "reload",
        "forceReload",
        "toggleDevTools",
        "zoomIn",
        "zoomOut",
        "resetZoom",
        "undo",
        "redo",
      ])
        expect(roles).not.toContain(role);
    },
  );
});

describe("Undo and Redo (UX §2.4)", () => {
  test("show their keys but leave them to the editor keymap", () => {
    const { template, sent } = build("darwin", { hasDoc: true });
    const undo = byId(template, "edit.undo");
    const redo = byId(template, "edit.redo");
    expect(undo?.accelerator).toBe("CmdOrCtrl+Z");
    expect(undo?.registerAccelerator).toBe(false);
    expect(redo?.accelerator).toBe("Shift+Cmd+Z");
    expect(redo?.registerAccelerator).toBe(false);
    click(undo);
    click(redo);
    expect(sent).toEqual(["edit.undo", "edit.redo"]);
  });

  test("are disabled without a document", () => {
    const { template } = build("win32");
    expect(byId(template, "edit.undo")?.enabled).toBe(false);
    expect(byId(template, "edit.redo")?.accelerator).toBe("Ctrl+Y");
  });

  test("clipboard items keep their roles", () => {
    const roles = flatten(build("linux").template).map((item) => item.role);
    for (const role of ["cut", "copy", "paste", "pasteAndMatchStyle"] as const)
      expect(roles).toContain(role);
  });
});

describe("Text size keys (preferences C2)", () => {
  test("⌘= ⌘+ ⌘- ⌘0 step the document's text size", () => {
    const { template, sent } = build("darwin");
    const larger = byId(template, "text.larger");
    const plus = byId(template, "text.larger.plus");
    expect(larger?.accelerator).toBe("CmdOrCtrl+=");
    expect(plus?.accelerator).toBe("CmdOrCtrl+Plus");
    expect(plus?.visible).toBe(false);
    expect(byId(template, "text.smaller")?.accelerator).toBe("CmdOrCtrl+-");
    expect(byId(template, "text.reset")?.accelerator).toBe("CmdOrCtrl+0");
    click(larger);
    click(plus);
    click(byId(template, "text.smaller"));
    click(byId(template, "text.reset"));
    expect(sent).toEqual([
      "text.larger",
      "text.larger",
      "text.smaller",
      "text.reset",
    ]);
  });

  test("the ladder's ends disable Larger or Smaller", () => {
    const top = build("darwin", {
      textSize: 32,
      minTextSize: 14,
      maxTextSize: 32,
    }).template;
    expect(byId(top, "text.larger")?.enabled).toBe(false);
    expect(byId(top, "text.larger.plus")?.enabled).toBe(false);
    expect(byId(top, "text.smaller")?.enabled).toBe(true);
    const bottom = build("darwin", {
      textSize: 14,
      minTextSize: 14,
      maxTextSize: 32,
    }).template;
    expect(byId(bottom, "text.smaller")?.enabled).toBe(false);
  });
});

describe("keys per platform (UX §4.6)", () => {
  test("AltGr combos are menu-only off macOS", () => {
    for (const id of ["window.new", "import", "reading.toggle"]) {
      expect(byId(build("darwin").template, id)?.accelerator).toBeDefined();
      expect(byId(build("win32").template, id)?.accelerator).toBeUndefined();
      expect(byId(build("linux").template, id)?.accelerator).toBeUndefined();
    }
  });

  test("Toggle Sidebar is ⌃⌘S on macOS and Ctrl+Shift+D elsewhere", () => {
    expect(byId(build("darwin").template, "sidebar.toggle")?.accelerator).toBe(
      "Ctrl+Cmd+S",
    );
    expect(byId(build("win32").template, "sidebar.toggle")?.accelerator).toBe(
      "Ctrl+Shift+D",
    );
  });

  test("full screen is ⌃⌘F on macOS and F11 elsewhere", () => {
    const fullScreen = (platform: MenuPlatform) =>
      flatten(build(platform).template).find(
        (item) => item.role === "togglefullscreen",
      )?.accelerator;
    expect(fullScreen("darwin")).toBe("Ctrl+Cmd+F");
    expect(fullScreen("win32")).toBe("F11");
  });

  test("⌘W closes the window; there are no tabs yet", () => {
    const close = flatten(build("darwin").template).find(
      (item) => item.role === "close",
    );
    expect(close?.accelerator).toBe("CmdOrCtrl+W");
  });

  test("no accelerator is bound twice", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const keys = flatten(build(platform).template)
        .map((item) => item.accelerator)
        .filter((key): key is string => typeof key === "string");
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("state (app.menuState)", () => {
  test("check marks and radios follow the window", () => {
    const { template } = build("darwin", {
      hasDoc: true,
      hasSidebar: true,
      sidebar: false,
      outline: false,
      simpleToolbar: true,
      readingMode: true,
      spellcheck: false,
      pageWidth: "wide",
      pageFont: "mono",
    });
    expect(byId(template, "sidebar.toggle")?.label).toBe("Show Sidebar");
    expect(byId(template, "outline.toggle")?.label).toBe("Show Outline");
    expect(byId(template, "toolbar.simple.toggle")?.checked).toBe(true);
    expect(byId(template, "reading.toggle")?.checked).toBe(true);
    expect(byId(template, "spellcheck.toggle")?.checked).toBe(false);
    expect(byId(template, "page.width.wide")?.checked).toBe(true);
    expect(byId(template, "page.font.mono")?.checked).toBe(true);
    expect(byId(template, "page.font.default")?.checked).toBe(false);
    expect(byId(template, "page.width.standard")?.checked).toBe(false);
  });

  test("classic checks no width; no sidebar disables its toggle", () => {
    const { template } = build("win32", { hasDoc: true });
    for (const width of ["narrow", "standard", "wide", "full"])
      expect(byId(template, `page.width.${width}`)?.checked).toBe(false);
    expect(byId(template, "sidebar.toggle")?.enabled).toBe(false);
    expect(byId(template, "sidebar.toggle")?.label).toBe("Hide sidebar");
  });

  test("Import waits for P2.8", () => {
    expect(byId(build("darwin").template, "import")?.enabled).toBe(false);
    expect(
      byId(build("darwin", { canImport: true }).template, "import")?.enabled,
    ).toBe(true);
  });

  test("every OS has Edit › Spelling (Linux ships its dictionary, #100)", () => {
    for (const platform of ["darwin", "win32", "linux"] as const)
      expect(byId(build(platform).template, "spellcheck.toggle")).toBeDefined();
  });
});

describe("File › Open Link… (P4.5)", () => {
  test("shows only while live sharing is on, after Import (and Import Folder)", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(byId(build(platform).template, "openLink")).toBeUndefined();
      const file = build(platform, {}, false, true).template.find(
        (item) => item.label === "File",
      );
      const ids = ((file?.submenu ?? []) as Item[]).map((item) => item.id);
      // Windows and Linux list Import Folder… (IM2) right after Import….
      const last = ids.includes("importFolder") ? "importFolder" : "import";
      expect(ids.indexOf("openLink")).toBe(ids.indexOf(last) + 1);
    }
  });

  test("sends its intent; the window runs it", () => {
    const menu = build("linux", {}, false, true);
    click(byId(menu.template, "openLink"));
    expect(menu.sent).toEqual(["openLink"]);
  });
});

describe("items main runs itself", () => {
  test("New Window, Help, What's New and Report open without an intent", () => {
    const menu = build("darwin");
    click(byId(menu.template, "window.new"));
    click(byId(menu.template, "help.open"));
    click(byId(menu.template, "help.whatsNew"));
    click(byId(menu.template, "help.report"));
    expect(menu.windows()).toBe(1);
    expect(menu.opened).toEqual(["help", "whatsNew", "report"]);
    expect(menu.sent).toEqual([]);
  });

  test("Help lists Help, What's New, Keyboard Shortcuts, then Report a Problem (P3.4, OB2)", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const help = build(platform).template.find(
        (item) => item.role === "help",
      );
      const ids = ((help?.submenu ?? []) as Item[]).map(
        (item) => item.id ?? "-",
      );
      expect(ids.slice(0, 5)).toEqual([
        "help.open",
        "help.whatsNew",
        "shortcuts.open",
        "-",
        "help.report",
      ]);
    }
    const mac = byId(build("darwin").template, "help.whatsNew");
    const win = byId(build("win32").template, "help.whatsNew");
    expect([mac?.label, win?.label]).toEqual(["What's New", "What's new"]);
  });

  test("every intent the menu sends is in the contract", () => {
    const sent = new Set<string>();
    for (const platform of ["darwin", "win32"] as const) {
      const menu = build(
        platform,
        { hasDoc: true, canImport: true },
        false,
        true,
      );
      for (const item of flatten(menu.template)) click(item);
      for (const intent of menu.sent) {
        expect(MENU_INTENTS).toContain(intent);
        sent.add(intent);
      }
      // macOS's Import… dialog takes folders too (IM2).
      expect(menu.sent.includes("importFolder")).toBe(platform !== "darwin");
    }
    expect(sent).toEqual(new Set(MENU_INTENTS));
  });
});

describe("contract guards", () => {
  test("app.menuState takes the known fields only", () => {
    const guard = calls["app.menuState"].req;
    expect(guard({})).toBe(true);
    expect(
      guard({ hasDoc: true, pageWidth: "full", textSize: 18, maxTextSize: 32 }),
    ).toBe(true);
    expect(guard({ pageWidth: "huge" })).toBe(false);
    expect(guard({ textSize: 0 })).toBe(false);
    expect(guard({ hasDoc: "yes" })).toBe(false);
    expect(guard({ label: "Quit" })).toBe(false);
  });

  test("app.popupMenu takes a point in the window", () => {
    const guard = calls["app.popupMenu"].req;
    expect(guard({ x: 0, y: 40 })).toBe(true);
    expect(guard({ x: -1, y: 0 })).toBe(false);
    expect(guard({ x: 1.5, y: 0 })).toBe(false);
  });

  test("app.menuIntent carries a known intent", () => {
    expect(events["app.menuIntent"]({ intent: "text.larger" })).toBe(true);
    expect(events["app.menuIntent"]({ intent: "app.quit" })).toBe(false);
    expect(events["app.windowState"]({ fullScreen: true })).toBe(true);
  });
});

describe("File › Version History… (P4.8)", () => {
  test("sends its intent, only with a document, in each OS's case", () => {
    const mac = build("darwin", { hasDoc: true });
    const item = byId(mac.template, "doc.versions");
    expect(item?.label).toBe("Version History…");
    expect(item?.enabled).toBe(true);
    click(item);
    expect(mac.sent).toEqual(["doc.versions"]);
    expect(byId(build("darwin").template, "doc.versions")?.enabled).toBe(false);
    expect(
      byId(build("win32", { hasDoc: true }).template, "doc.versions")?.label,
    ).toBe("Version history…");
  });
});

describe("File › Export All… (UX §5.4)", () => {
  test("is there when main offers it, and asks main", () => {
    let exports = 0;
    const template = buildMenuTemplate({
      platform: "darwin",
      state: {},
      send: () => undefined,
      newWindow: () => undefined,
      openHelp: () => undefined,
      openWhatsNew: () => undefined,
      reportProblem: () => undefined,
      showAbout: () => undefined,
      openSettings: () => undefined,
      checkForUpdates: () => undefined,
      restartToUpdate: () => undefined,
      updateReady: false,
      exportAll: () => {
        exports += 1;
      },
    });
    const item = byId(template, "export.all");
    expect(item?.label).toBe("Export All…");
    click(item);
    expect(exports).toBe(1);
    expect(byId(build("darwin").template, "export.all")).toBeUndefined();
  });
});

describe("File › Send a Copy ▸ and Print… (P2.8+, details spec §8.1)", () => {
  const ready: MenuState = { hasDoc: true, canExport: true };

  test("macOS: the exports, Copy as Markdown and Share…, then Print… on ⌘P", () => {
    const mac = build("darwin", ready);
    const sendCopy = byId(mac.template, "sendCopy");
    expect(sendCopy?.label).toBe("Send a Copy");
    expect(sendCopy?.enabled).toBe(true);
    const items = sendCopy?.submenu as Item[];
    expect(titles(items)).toEqual([
      "Markdown…",
      "Web Page…",
      "TinyDocy Document…",
      undefined,
      "Copy as Markdown",
      "Share…",
    ]);
    for (const item of items) click(item);
    expect(mac.sent).toEqual([
      "sendCopy.md",
      "sendCopy.html",
      "sendCopy.tinydoc",
      "sendCopy.copyMarkdown",
      "sendCopy.share",
    ]);
    const print = byId(mac.template, "doc.print");
    expect(print?.label).toBe("Print…");
    expect(print?.accelerator).toBe("CmdOrCtrl+P");
    expect(print?.registerAccelerator).toBeUndefined();
    click(print);
    expect(mac.sent.at(-1)).toBe("doc.print");
  });

  test("Windows and Linux: sentence case, no Share (it needs a native add-on)", () => {
    for (const platform of ["win32", "linux"] as const) {
      const { template } = build(platform, ready);
      const sendCopy = byId(template, "sendCopy");
      expect(sendCopy?.label).toBe("Send a copy");
      expect(titles(sendCopy?.submenu as Item[])).toEqual([
        "Markdown…",
        "Web page…",
        "TinyDocy document…",
        undefined,
        "Copy as Markdown",
      ]);
      expect(byId(template, "sendCopy.share")).toBeUndefined();
      expect(byId(template, "doc.print")?.accelerator).toBe("CmdOrCtrl+P");
    }
  });

  test("disabled without a focused document; Send a Copy also needs file actions", () => {
    const none = build("darwin");
    expect(byId(none.template, "sendCopy")?.enabled).toBe(false);
    expect(byId(none.template, "sendCopy.md")?.enabled).toBe(false);
    expect(byId(none.template, "doc.print")?.enabled).toBe(false);
    const devHost = build("darwin", { hasDoc: true });
    expect(byId(devHost.template, "sendCopy")?.enabled).toBe(false);
    expect(byId(devHost.template, "doc.print")?.enabled).toBe(true);
  });

  test("sits after Import…, inside File", () => {
    const file = build("darwin", ready).template.find(
      (menu) => menu.label === "File",
    );
    const ids = ((file?.submenu ?? []) as Item[]).map((item) => item.id ?? "-");
    const at = ids.indexOf("import");
    expect(ids.slice(at, at + 4)).toEqual([
      "import",
      "-",
      "sendCopy",
      "doc.print",
    ]);
  });

  test("the window can say it exports", () => {
    expect(calls["app.menuState"].req({ canExport: true })).toBe(true);
    expect(events["app.menuIntent"]({ intent: "sendCopy.share" })).toBe(true);
    expect(events["app.menuIntent"]({ intent: "doc.print" })).toBe(true);
  });
});
