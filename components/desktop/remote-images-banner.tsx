"use client";

/**
 * The "Remote images blocked" banner (UX §5.3; plan §3.5 D4): shown with a
 * document that opens with remote images and no consent, never inserted
 * mid-session. Load Images saves the consent for this document only (never
 * a setting, UX §7), and every image in it loads.
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ImageOffIcon } from "@/lib/icons";

export const REMOTE_IMAGES_BANNER_COPY = {
  label: "Images from the internet",
  text: "This document has images from the internet. Loading them tells those sites you opened it.",
  action: "Load Images",
  hint: "Always load images in this document",
  failed: "Couldn't load the images. Try again.",
} as const;

export function RemoteImagesBanner({
  onLoad,
}: {
  /** Saves the consent; resolves false when it couldn't. */
  onLoad: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <section
      className="dk-banner dk-banner--images"
      aria-label={REMOTE_IMAGES_BANNER_COPY.label}
      data-testid="remote-images-banner"
    >
      <ImageOffIcon className="dk-banner__icon" aria-hidden="true" />
      <p className="dk-banner__text" dir="auto">
        {REMOTE_IMAGES_BANNER_COPY.text}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="dk-banner__action"
        title={REMOTE_IMAGES_BANNER_COPY.hint}
        aria-describedby="dk-images-hint"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onLoad().then((saved) => {
            if (!saved) setBusy(false);
          });
        }}
      >
        {REMOTE_IMAGES_BANNER_COPY.action}
      </Button>
      <span id="dk-images-hint" hidden>
        {REMOTE_IMAGES_BANNER_COPY.hint}
      </span>
    </section>
  );
}
