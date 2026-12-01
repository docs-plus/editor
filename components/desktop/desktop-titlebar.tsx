"use client";

/**
 * The window's title bar row (P2.9a, UX §2.1): 40 px, the sidebar's tone,
 * a drag region everywhere but its buttons.
 * - macOS: the traffic lights sit in its leading 78 px (none in full
 *   screen, where macOS hides them).
 * - Windows: ≡ first (it pops the application menu, as do Alt and F10),
 *   and nothing under the caption buttons Windows draws at the end.
 * - Linux keeps its native frame and menu bar; the shell shows this row
 *   there only when the window is too narrow for the sidebar.
 *
 * The row shows the window's title until window tabs take its place.
 */
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { MenuIcon, PanelLeftIcon } from "@/lib/icons";

import {
  type ChromePlatform,
  installMenuKeys,
  type WindowChrome,
} from "./window-chrome";

export interface DesktopTitlebarProps {
  platform: ChromePlatform;
  /** Null on Linux and in the dev bridge: no ≡ menu, no full screen. */
  chrome: WindowChrome | null;
  title: string;
  sidebarShown: boolean;
  onToggleSidebar(): void;
  /** The end of the bar: the sharing chip and Share (P4.4b). */
  trailing?: ReactNode;
}

export function DesktopTitlebar({
  platform,
  chrome,
  title,
  sidebarShown,
  onToggleSidebar,
  trailing = null,
}: DesktopTitlebarProps) {
  const [fullScreen, setFullScreen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => chrome?.onFullScreen(setFullScreen), [chrome]);

  const openMenu = useCallback(() => {
    const rect = menuButton.current?.getBoundingClientRect();
    chrome?.popupMenu(
      Math.round(rect?.left ?? 0),
      Math.round(rect?.bottom ?? 40),
    );
  }, [chrome]);

  const windowsMenu = platform === "win32" && chrome !== null;
  useEffect(
    () => (windowsMenu ? installMenuKeys(openMenu) : undefined),
    [windowsMenu, openMenu],
  );

  return (
    <div
      className="dk-titlebar"
      data-platform={platform}
      data-full-screen={fullScreen ? "" : undefined}
      data-testid="desktop-titlebar"
    >
      {windowsMenu ? (
        <button
          ref={menuButton}
          type="button"
          className="dk-toggle"
          aria-label="Menu"
          aria-haspopup="menu"
          onClick={openMenu}
        >
          <MenuIcon aria-hidden="true" />
        </button>
      ) : null}
      <button
        type="button"
        className="dk-toggle"
        aria-label={sidebarShown ? "Hide sidebar" : "Show sidebar"}
        aria-expanded={sidebarShown}
        onClick={onToggleSidebar}
      >
        <PanelLeftIcon aria-hidden="true" />
      </button>
      <div className="dk-titlebar-title" dir="auto" aria-hidden="true">
        {title}
      </div>
      {trailing ? <div className="dk-titlebar-end">{trailing}</div> : null}
    </div>
  );
}
