import type { Metadata } from "next";

import { ConsentEntry } from "@/components/desktop/consent/consent-entry";

// Desktop routes are an allowlist of *.desktop.tsx files (next.config.ts):
// the consent window's page (P4.4a). The web has no /consent.
export const metadata: Metadata = { title: "Share" };

export default function ConsentPage() {
  return <ConsentEntry />;
}
