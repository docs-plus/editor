"use client";

/**
 * The `/s/[id]` handoff page (P4.3; plan §5.4, details §8.2). Until the
 * reader clicks it loads nothing (no request, no socket, no title), so a
 * mail link scanner or a chat preview never opens the document. On mount
 * it reads the secret from the fragment into memory, then strips it from
 * the address bar and history. Continue in browser loads the view chunk;
 * with `NEXT_PUBLIC_LIBRARY=1` and `NEXT_PUBLIC_LIBRARY_SHARING=1`, Add to
 * My documents hands the link to the library's join address (W10).
 */
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { libraryOrigin } from "@/lib/library/copy-protocol";
import {
  deepLinkFor,
  type HandoffActions,
  type HandoffLink,
  handoffActions,
  readHandoffLink,
  SHARE_PREVIEW_TITLE,
  shareLinkFor,
  strippedUrl,
} from "@/lib/sharing/handoff";
import { libraryJoinUrl } from "@/lib/sharing/library-join";
import { LINK_PROBLEM_COPY } from "@/lib/sharing/link";

import { ShareReportLink } from "./share-report";

import "./share.scss";

const ShareView = dynamic(
  () => import("@/components/share/share-view").then((m) => m.ShareView),
  { ssr: false },
);

type JoinLink = Extract<HandoffLink, { kind: "join" }>;

function readPlatform(): HandoffActions {
  return handoffActions({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone: window.matchMedia?.("(display-mode: standalone)").matches,
  });
}

export function ShareHandoff({ shareId }: { shareId: string }) {
  // Read on the client only: the server never sees the fragment.
  const [link, setLink] = useState<HandoffLink | null>(null);
  const [actions, setActions] = useState<HandoffActions | null>(null);
  const [joined, setJoined] = useState<JoinLink | null>(null);
  const [copied, setCopied] = useState(false);
  // Read once: a second effect run (React's dev double-invoke) would find
  // the fragment already stripped.
  const captured = useRef<HandoffLink | null>(null);

  useEffect(() => {
    // `null` state: through Next's patch, an entry Next didn't write makes
    // its router adopt the new URL; its own state (`__NA`) would skip that.
    const strip = () =>
      window.history.replaceState(null, "", strippedUrl(window.location.href));
    if (!captured.current) {
      captured.current = readHandoffLink(shareId, window.location.hash);
      // In memory only (never sessionStorage), and out of the address bar
      // and history before anything else can read it.
      strip();
    }
    setLink(captured.current);
    setActions(readPlatform());
    // Next's router patches `replaceState` in its own effect, which runs
    // after this one, so the strip above never reached its canonical URL
    // (a refresh, a server action or a Link would write `#e=…` back).
    // Strip again once the patch is in place.
    const timer = setTimeout(strip, 0);
    return () => clearTimeout(timer);
  }, [shareId]);

  if (joined) return <ShareView link={joined} />;

  return (
    <main className="share-handoff">
      <div className="share-handoff-card">
        <h1>{SHARE_PREVIEW_TITLE}</h1>
        {link === null ? null : link.kind === "join" ? (
          <>
            <p>
              Someone shared a live document with you. Opening it connects to
              this site and shows you the document.
            </p>
            <div className="share-handoff-actions">
              <Button onClick={() => setJoined(link)}>
                Continue in browser
              </Button>
              {/* W10: keep it in My documents, live (§8.1). The secret
                  rides in the library URL's fragment, never to a server. */}
              {process.env.NEXT_PUBLIC_LIBRARY === "1" &&
              process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1" ? (
                <Button
                  variant="outline"
                  onClick={() =>
                    window.location.assign(
                      libraryJoinUrl(link, libraryOrigin()),
                    )
                  }
                >
                  Add to My documents
                </Button>
              ) : null}
              {actions?.openInApp && (
                <Button
                  variant="outline"
                  onClick={() =>
                    window.location.assign(
                      deepLinkFor(window.location.host, link),
                    )
                  }
                >
                  Open in TinyDocy
                </Button>
              )}
              {actions?.copyLink && (
                <Button
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(shareLinkFor(window.location.origin, link))
                      .then(() => setCopied(true));
                  }}
                >
                  {copied ? "Link copied" : "Copy link"}
                </Button>
              )}
            </div>
          </>
        ) : (
          <p role="alert">{LINK_PROBLEM_COPY[link.kind]}</p>
        )}
        <p className="share-handoff-footer">
          <ShareReportLink shareId={shareId} />
        </p>
      </div>
    </main>
  );
}
