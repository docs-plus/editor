"use client";

import { usePathname } from "next/navigation";
import Script from "next/script";
import { useEffect, useState } from "react";

import { PrivacyLink } from "@/components/site-page/privacy-link";
import { Button } from "@/components/ui/button";
import {
  ANALYTICS_CONSENT_EVENT,
  hasPrivacySignal,
  initGtag,
  isAutomatedBrowser,
  readConsent,
  revokeGtag,
  saveConsent,
  trackPageView,
} from "@/lib/analytics";
import {
  GA_MEASUREMENT_ID,
  isAnalyticsExcludedPath,
} from "@/lib/analytics-config";
import { t } from "@/lib/i18n/t-core";
import { isLibrarySurface } from "@/lib/library/surface";

type TagState = "idle" | "ask" | "loaded";

function resolveTagState(): TagState {
  // No analytics and no consent prompt in My documents (web library §5.3).
  if (!GA_MEASUREMENT_ID || isLibrarySurface()) return "idle";
  if (isAutomatedBrowser(navigator) || hasPrivacySignal(navigator)) {
    return "idle";
  }
  const consent = readConsent();
  if (consent === "granted") return "loaded";
  return consent === "denied" ? "idle" : "ask";
}

/**
 * Opt-in GA4. Renders nothing on the server, nothing without
 * NEXT_PUBLIC_GA_MEASUREMENT_ID, and never requests gtag.js before Allow.
 */
function GoogleAnalyticsTag() {
  const [state, setState] = useState<TagState>("idle");
  const pathname = usePathname();

  useEffect(() => {
    if (!GA_MEASUREMENT_ID) return;
    const id = GA_MEASUREMENT_ID;
    const sync = () => {
      const next = resolveTagState();
      if (next === "loaded") initGtag(id);
      else revokeGtag(id);
      setState(next);
    };
    sync();
    window.addEventListener(ANALYTICS_CONSENT_EVENT, sync);
    return () => window.removeEventListener(ANALYTICS_CONSENT_EVENT, sync);
  }, []);

  useEffect(() => {
    if (state === "loaded") trackPageView(pathname);
  }, [pathname, state]);

  if (!GA_MEASUREMENT_ID || state === "idle") return null;

  if (state === "loaded") {
    return (
      <Script
        id="ga-gtag"
        src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
        strategy="lazyOnload"
      />
    );
  }

  return (
    <section
      aria-label={t("consent.prompt.label", "Analytics consent")}
      className="fixed bottom-4 left-4 z-50 max-w-sm rounded-md border bg-background p-3 text-xs shadow-md"
      data-nosnippet
    >
      <p className="text-muted-foreground">
        {t(
          "consent.prompt.text",
          "Can we count visits and feature use with Google Analytics? It never sees what you write. Google sets a cookie for up to 13 months.",
        )}{" "}
        <PrivacyLink className="underline underline-offset-2" />
      </p>
      <div className="mt-2 flex justify-end gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => saveConsent("denied")}
        >
          {t("consent.prompt.decline", "Decline")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => saveConsent("granted")}
        >
          {t("consent.prompt.allow", "Allow")}
        </Button>
      </div>
    </section>
  );
}

/**
 * Null in the desktop build (OF1): the layout never mounts it there, and
 * the literal check also drops the tag and the consent prompt from the
 * bundle (the layout's import keeps this client module in it).
 */
/** No tag, consent prompt or page view on excluded paths (`/s/`, P4.3). */
function GoogleAnalyticsOutsideShares() {
  const pathname = usePathname();
  return isAnalyticsExcludedPath(pathname) ? null : <GoogleAnalyticsTag />;
}

export const GoogleAnalytics =
  process.env.NEXT_PUBLIC_APP_TARGET === "desktop"
    ? () => null
    : GoogleAnalyticsOutsideShares;
