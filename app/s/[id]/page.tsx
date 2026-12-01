import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ShareHandoff } from "@/components/share/share-handoff";
import {
  SHARE_PREVIEW_DESCRIPTION,
  SHARE_PREVIEW_TITLE,
} from "@/lib/sharing/handoff";
import { SHARES_ENABLED } from "@/lib/sharing/share-flag";
import { isShareId } from "@/lib/sharing/share-name";

/**
 * `/s/[id]`: the click-to-open handoff page and the single-document view
 * (P4.3). Dark until `NEXT_PUBLIC_SHARES=1`. The server renders only the
 * generic card: it never looks the share up, so a link preview learns
 * nothing (the secret is in the fragment, which never reaches a server).
 * `no-referrer`, `noindex` and the `/s/` CSP come from `next.config.ts`.
 */
export const metadata: Metadata = {
  title: { absolute: SHARE_PREVIEW_TITLE },
  description: SHARE_PREVIEW_DESCRIPTION,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  openGraph: {
    title: SHARE_PREVIEW_TITLE,
    description: SHARE_PREVIEW_DESCRIPTION,
  },
  twitter: {
    title: SHARE_PREVIEW_TITLE,
    description: SHARE_PREVIEW_DESCRIPTION,
  },
};

export default async function SharePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!SHARES_ENABLED) notFound();
  const { id } = await params;
  if (!isShareId(id)) notFound();
  return <ShareHandoff shareId={id} />;
}
