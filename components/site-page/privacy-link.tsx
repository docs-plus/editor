import Link from "next/link";
import type { ReactNode } from "react";

import { SITE_URL } from "@/lib/site-config";

/**
 * The privacy policy link. `/privacy` is a web page only, so desktop builds
 * (`NEXT_PUBLIC_APP_TARGET=desktop`) link to the website's copy instead: a
 * new window, which the desktop shell opens in the system browser. A plain
 * anchor is never prefetched, so the app never asks its own origin for
 * `/privacy`. The comparison folds at build time. `newTab` (the web
 * Settings dialog, W13) keeps the editor open behind it.
 */
export function PrivacyLink({
  className,
  newTab = false,
  children = "Privacy",
}: {
  className?: string;
  newTab?: boolean;
  children?: ReactNode;
}) {
  if (process.env.NEXT_PUBLIC_APP_TARGET === "desktop") {
    return (
      <a
        href={`${SITE_URL}/privacy`}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        {children}
      </a>
    );
  }
  if (newTab) {
    return (
      <a
        href="/privacy"
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        {children}
      </a>
    );
  }
  return (
    <Link href="/privacy" className={className}>
      {children}
    </Link>
  );
}
