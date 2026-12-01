"use client";

/**
 * The keyboard shortcut sheet's key and host (OB2): ⌘/ on the window, or
 * `openShortcutSheet()` from the palette and the desktop menu, fetches the
 * sheet's chunk and shows it. Lives in the app shell, outside the editor
 * chunk, like `FindLoader`. A key pressed in another dialog is left alone.
 */
import { type ComponentType, useEffect, useState } from "react";

import { isMacPlatform } from "@/components/find/find-keys";
import type { AppKeyTarget } from "@/lib/app-keymap";

import {
  isShortcutSheetKey,
  OPEN_SHORTCUT_SHEET_EVENT,
} from "./open-shortcut-sheet";
import type { ShortcutSheetProps } from "./shortcut-sheet";

const loadSheet = () =>
  import("./shortcut-sheet").then((module) => module.ShortcutSheet);

export function ShortcutSheetLoader({ target }: { target: AppKeyTarget }) {
  const [Sheet, setSheet] = useState<ComponentType<ShortcutSheetProps> | null>(
    null,
  );
  const [open, setOpen] = useState(false);
  const [mac, setMac] = useState(false);

  useEffect(() => {
    const isMac = isMacPlatform();
    setMac(isMac);
    const show = () => {
      setOpen(true);
      void loadSheet().then(
        (sheet) => setSheet(() => sheet),
        () => setOpen(false),
      );
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (!isShortcutSheetKey(event, isMac)) return;
      const inDialog =
        event.target instanceof Element &&
        event.target.closest('[role="dialog"]:not([data-shortcut-sheet])');
      if (inDialog) return;
      event.preventDefault();
      show();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_SHORTCUT_SHEET_EVENT, show);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_SHORTCUT_SHEET_EVENT, show);
    };
  }, []);

  if (!open || !Sheet) return null;
  return <Sheet target={target} mac={mac} onClose={() => setOpen(false)} />;
}
