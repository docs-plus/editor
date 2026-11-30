import type { Metadata } from "next";

import { SettingsEntry } from "@/components/settings/settings-entry";

// Desktop routes are an allowlist of *.desktop.tsx files (next.config.ts):
// the Settings window's page (P2.9b). The web has no /settings.
export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return <SettingsEntry />;
}
