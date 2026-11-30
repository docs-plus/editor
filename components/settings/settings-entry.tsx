"use client";

/**
 * The Settings page's client boundary: it talks to main through the
 * preload's bridge, so it renders in the browser only. Its own chunk: it
 * never loads the editor (UX §7).
 */
import dynamic from "next/dynamic";

const SettingsRoot = dynamic(
  () => import("./settings-root").then((module) => module.SettingsRoot),
  { ssr: false },
);

export function SettingsEntry() {
  return <SettingsRoot />;
}
