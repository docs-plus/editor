import type { Metadata } from "next";

import { readBundledNotes } from "@/components/whats-new/read-notes";
import { WhatsNewPage } from "@/components/whats-new/whats-new-page";

// Desktop routes are an allowlist of *.desktop.tsx files (next.config.ts):
// Help › What's New (P3.4, test and release strategy §5.4). Read at build
// time from `desktop/whats-new/`, so the window never fetches anything.
// The web has no /whats-new; its /releases page (brand design B6) comes
// later from the same files.
export const metadata: Metadata = { title: { absolute: "What's New" } };

export default function WhatsNew() {
  return <WhatsNewPage releases={readBundledNotes()} />;
}
