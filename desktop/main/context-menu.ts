/**
 * The editor's native context menu (UX design §2.3 "Right-click shows
 * nothing", §2.5 "Editor text"; P2.9a). Electron has no default menu, so
 * main builds one from the `context-menu` event's parameters:
 *
 *   Spelling suggestions (up to 5) · Add to Dictionary   (a misspelled word)
 *   Cut · Copy · Paste · Paste and Match Style · Select All
 *   Open Link · Copy Link                                 (an https link)
 *   Look Up “word”                                        (macOS, a selection)
 *
 * The template is data (`context-menu-template.ts`), so a unit test covers
 * it. The menu appears only in the app's own top frame (an embed's frame
 * gets none) and only when it has an item.
 */
import { type BrowserWindow, clipboard, Menu } from "electron";

import { buildContextMenuTemplate } from "./context-menu-template";
import { diagnostics } from "./diagnostics";
import { openExternally } from "./session-hardening";

/** Shows the menu for right-clicks in the app's top frame. */
export function installContextMenu(window: BrowserWindow): void {
  const contents = window.webContents;
  contents.on("context-menu", (_event, params) => {
    // An embed's frame (a YouTube player) gets no menu of ours.
    if (params.frame && params.frame.parent !== null) return;
    const template = buildContextMenuTemplate(params, {
      mac: process.platform === "darwin",
      replaceMisspelling: (word) => contents.replaceMisspelling(word),
      addToDictionary: (word) =>
        contents.session.addWordToSpellCheckerDictionary(word),
      openLink: (url) => openExternally(contents.id, url, true),
      copyLink: (url) => clipboard.writeText(url),
      lookUp: () => contents.showDefinitionForSelection(),
    });
    if (template.length === 0) return;
    diagnostics.log("context_menu");
    Menu.buildFromTemplate(template).popup({ window });
  });
}
