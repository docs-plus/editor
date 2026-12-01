"use client";

import { useEffect } from "react";

import { watchPrintImages } from "@/lib/print-key";
import { watchPrintTheme } from "@/lib/print-theme";
import { watchSystemTheme } from "@/lib/theme";

/**
 * Follows OS light/dark changes while the theme is System (F3), and prints
 * in the light theme (E6) with every image loaded (P2.9b+). ⌘P is the
 * page's print key on the web only; the desktop app leaves the key to its
 * File › Print… menu item. A leaf in the root layout, so it also runs on
 * `/about`; never in the editor shell.
 */
export function ThemeRuntime(): null {
  useEffect(() => watchSystemTheme(), []);
  useEffect(() => watchPrintTheme(), []);
  useEffect(
    () =>
      watchPrintImages({
        key: process.env.NEXT_PUBLIC_APP_TARGET !== "desktop",
      }),
    [],
  );
  return null;
}
