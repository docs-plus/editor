"use client";

/**
 * The `/s/[id]` single-document view (P4.3), loaded only after Continue in
 * browser. It reads `/api/info` (sharing on? the schema floor), derives
 * the join token from the in-memory secret, and opens the share through
 * its own `DocSession` (`share-doc-session.ts`): no `global-tabs`, no
 * device copy, nothing stored but verified image bytes (P4.3+).
 */
import type { AnyExtension } from "@tiptap/core";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import {
  SkeletonDocument,
  SkeletonEditorBody,
} from "@/components/app-skeleton";
import type { DocumentComments } from "@/components/document-editor/comments-mount";
import type { ImageStoreHost } from "@/components/document-editor/image-store-host";
import { PageFrame } from "@/components/prefs/page-frame";
import { createShareImages } from "@/components/share/share-images";
import { ShareReportLink } from "@/components/share/share-report";
import { SchemaFloor } from "@/extensions/schema-floor/schema-floor";
import { getHocuspocusWsUrl } from "@/lib/hocuspocus";
import { OFFLINE_CACHE_ENABLED } from "@/lib/offline/offline-cache";
import { createShareBlobStore } from "@/lib/platform/web/share-blob-store";
import {
  createShareSession,
  SERVER_BUSY_REASON,
  type ShareConnection,
  type ShareSession,
} from "@/lib/platform/web/share-doc-session";
import { withShareRetries } from "@/lib/platform/web/share-image-retries";
import type { HandoffLink } from "@/lib/sharing/handoff";
import { SHARE_HEADER_COPY } from "@/lib/sharing/handoff";
import { hocusHttpOrigin } from "@/lib/sharing/hocus-http-origin";
import { fetchShareServerInfo } from "@/lib/sharing/server-info-client";
import { deleteShareAssetCache } from "@/lib/sharing/share-asset-db";
import { shareDocumentName } from "@/lib/sharing/share-name";
import type { ShareEndReason } from "@/lib/sharing/share-reasons";
import { SHARE_SCHEMA_FLOOR } from "@/lib/sharing/share-schema";
import { deriveJoinTokens } from "@/lib/sharing/share-web-tokens";

type JoinLink = Extract<HandoffLink, { kind: "join" }>;

// The sandbox's editor module, so the web has one editor chunk group
// (`sandbox-document-editor.tsx`).
const loadEditor = () =>
  Promise.all([
    import("@/components/editor-app/sandbox-document-editor"),
    import("@/components/prefs/page-text-styles"),
  ]).then(([module, styles]) =>
    styles.ready().then(() => module.WebDocumentEditor),
  );

const ShareDocumentEditor = dynamic(loadEditor, {
  ssr: false,
  loading: () => (
    <SkeletonEditorBody>
      <SkeletonDocument />
    </SkeletonEditorBody>
  ),
});

/** Why a live document stopped (plan §5.5 copy, P4.3). */
export const SHARE_ENDED_COPY: Readonly<Record<ShareEndReason, string>> = {
  sharing_stopped: "The person who shared this document stopped sharing it.",
  link_reset: "This link was replaced by a new one. Ask for the new link.",
  expired: "This live document ended 30 days after its last edit.",
  removed: "This document was removed by the server operator.",
};

/** Why the view couldn't start. */
export const SHARE_SETUP_COPY = {
  server: "This site isn't set up to open shared documents.",
  crypto:
    "This browser can't open shared documents. Try a current version of Chrome, Edge, Firefox or Safari.",
} as const;

/** Why syncing stopped for good (a refusal the server would repeat). */
export const SHARE_REFUSED_COPY: Readonly<Record<string, string>> = {
  document_too_large:
    "This document is larger than the server allows, so it stopped syncing. Changes made here now aren't saved.",
  schema_rejected:
    "The server didn't accept a change, so this page stopped syncing. Reload to keep editing.",
  other: "The server didn't open this document.",
};

/** A retryable refusal still there after its retries (share-doc-session). */
export const SHARE_PAUSED_COPY =
  "The server keeps turning down a change, so syncing is paused. Your edits stay on this page until you retry.";

/** The server is over its memory budget (`server_busy`). */
export const SHARE_SERVER_BUSY_COPY = {
  retrying: "The server is busy right now. Trying again…",
  paused:
    "The server is busy right now, so syncing is paused. Your edits stay on this page until you retry.",
} as const;

/** The status line under the header, or null when live. */
export function shareStatusCopy(
  connection: ShareConnection,
  role: JoinLink["role"],
): string | null {
  switch (connection.kind) {
    case "connecting":
      return "Connecting…";
    case "retrying":
      return connection.reason === SERVER_BUSY_REASON
        ? SHARE_SERVER_BUSY_COPY.retrying
        : "Can't reach this document right now. Trying again…";
    case "ended":
      return SHARE_ENDED_COPY[connection.reason];
    case "outdated":
      return "This page is out of date. Reload to keep editing.";
    case "refused":
      return SHARE_REFUSED_COPY[connection.reason] ?? SHARE_REFUSED_COPY.other;
    case "paused":
      return connection.reason === SERVER_BUSY_REASON
        ? SHARE_SERVER_BUSY_COPY.paused
        : SHARE_PAUSED_COPY;
    case "live":
      return connection.readOnly && role === "edit"
        ? "Editing was turned off for everyone. You can still read it."
        : null;
  }
}

/** The server's comments switch, as `/api/info` reports it. */
type CommentsMode = "on" | "readonly" | "off";

/**
 * Comments on the `/s/` view (P4.11; comments design §6.3): on in a build
 * with `NEXT_PUBLIC_COMMENTS=on` where the server has them (`HOCUS_COMMENTS`
 * `on`, or `readonly`: read only). Mounted once the share has gone live,
 * so the role is the server's, never a guess. A view link reads them; an
 * edit link comments, and once the share is view-only for everyone the
 * session's `view_only` reason makes them read-only with their own copy
 * (they hold an edit link: not "ask for an edit link"). The author id is
 * keyed by the share id (SEC-002: unrelated across shares). The web keeps
 * no `seen_sv`, so no New dot. Null: no comments mounted (yet).
 */
export function shareCommentRole({
  build,
  server,
  role,
  wentLive,
}: {
  build: boolean;
  server: CommentsMode;
  role: JoinLink["role"];
  wentLive: boolean;
}): "view" | "edit" | null {
  if (!build || server === "off" || !wentLive) return null;
  return role === "view" ? "view" : "edit";
}

/** Read inline: a module the editor chunk shares would split it. */
const COMMENTS_BUILD = process.env.NEXT_PUBLIC_COMMENTS === "on";

type Phase =
  | { kind: "starting" }
  | { kind: "message"; text: string }
  | {
      kind: "ready";
      share: ShareSession;
      images: ImageStoreHost;
      /** The editor's host extensions: the share's `SchemaFloor`. */
      extensions: readonly AnyExtension[];
      comments: CommentsMode;
    };

function ShareBar({
  link,
  connection,
  onRetry,
}: {
  link: JoinLink;
  connection: ShareConnection;
  onRetry?: () => void;
}) {
  const readOnly =
    link.role === "view" || (connection.kind === "live" && connection.readOnly);
  const status = shareStatusCopy(connection, link.role);
  return (
    <header className="share-bar">
      <p className="share-bar-line">
        <span>{SHARE_HEADER_COPY.live}</span>
        <span aria-hidden="true"> · </span>
        <span>
          {readOnly ? SHARE_HEADER_COPY.view : SHARE_HEADER_COPY.edit}
        </span>
        <span aria-hidden="true"> · </span>
        <ShareReportLink shareId={link.shareId} />
      </p>
      {status && (
        <p className="share-bar-status" role="status">
          {status}
          {connection.kind === "paused" && onRetry && (
            <>
              {" "}
              <button type="button" className="share-report" onClick={onRetry}>
                Retry
              </button>
            </>
          )}
        </p>
      )}
    </header>
  );
}

function LiveShare({
  link,
  share,
  images,
  extensions,
  commentsMode,
}: {
  link: JoinLink;
  share: ShareSession;
  images: ImageStoreHost;
  extensions: readonly AnyExtension[];
  commentsMode: CommentsMode;
}) {
  const connection = useSyncExternalStore(
    share.subscribe,
    share.getConnection,
    share.getConnection,
  );
  // Once live, stays mounted (a later retry or pause keeps the comments).
  const [wentLive, setWentLive] = useState(false);
  if (connection.kind === "live" && !wentLive) setWentLive(true);
  const role = shareCommentRole({
    build: COMMENTS_BUILD,
    server: commentsMode,
    role: link.role,
    wentLive,
  });
  const comments = useMemo<DocumentComments | undefined>(
    () =>
      role
        ? {
            lineage: `share:${link.shareId}`,
            kind: "share",
            role,
            feature: commentsMode,
          }
        : undefined,
    [role, commentsMode, link.shareId],
  );
  const stopped =
    connection.kind === "ended" ||
    connection.kind === "outdated" ||
    connection.kind === "refused";
  return (
    <div className="app-shell share-view">
      <ShareBar link={link} connection={connection} onRetry={share.retry} />
      <PageFrame>
        {({ readOnly, outlineOverlay }) => (
          <ShareDocumentEditor
            session={share.session}
            documentId={share.docId}
            readOnly={readOnly || stopped}
            // Reading mode still allows comments (comments §6.2).
            readOnlyReason={stopped ? "stopped" : readOnly ? "reading" : null}
            outlineOverlay={outlineOverlay}
            images={images}
            extensions={extensions}
            comments={comments}
          />
        )}
      </PageFrame>
    </div>
  );
}

export function ShareView({ link }: { link: JoinLink }) {
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });

  useEffect(() => {
    const controller = new AbortController();
    let share: ShareSession | null = null;
    let stopImages = () => {};
    void (async () => {
      const wsUrl = getHocuspocusWsUrl();
      const origin = hocusHttpOrigin(wsUrl);
      // Not a ws:/wss: URL: refuse rather than send the token anywhere else
      // (a relative image URL would carry it to this page's own origin).
      if (!origin) {
        setPhase({ kind: "message", text: SHARE_SETUP_COPY.server });
        return;
      }
      const info = await fetchShareServerInfo(origin, controller.signal);
      if (controller.signal.aborted) return;
      if (info.kind === "newer") {
        setPhase({
          kind: "message",
          text: "This server needs a newer TinyDocy. Reload the page to update.",
        });
        return;
      }
      if (info.kind === "ok" && info.shares === "off") {
        setPhase({
          kind: "message",
          text: "Sharing is turned off on this server right now.",
        });
        return;
      }
      let tokens: Awaited<ReturnType<typeof deriveJoinTokens>>;
      try {
        tokens = await deriveJoinTokens(link.role, link.secret);
      } catch {
        // No WebCrypto (an insecure origin, or a very old browser).
        setPhase({ kind: "message", text: SHARE_SETUP_COPY.crypto });
        return;
      }
      if (controller.signal.aborted) return;
      if (!OFFLINE_CACHE_ENABLED) void deleteShareAssetCache();
      const store = createShareBlobStore({
        cache: OFFLINE_CACHE_ENABLED,
        origin,
        shareId: link.shareId,
        // Either token reads images; the view one survives "view only".
        token: () => tokens.viewToken,
      });
      // Images not here yet retry like the desktop joiner's (P4.4d-3): on
      // a backoff, at once on the server's asset_available and each sync.
      const retries = withShareRetries(store, shareDocumentName(link.shareId));
      stopImages = retries.destroy;
      share = createShareSession({
        wsUrl,
        shareId: link.shareId,
        tokens,
        onAssetAvailable: retries.available,
        onSynced: retries.reconnected,
      });
      // The share ended: no more retries, but cached images still show.
      const ended = share;
      ended.subscribe(() => {
        if (ended.getConnection().kind === "ended") retries.stop();
      });
      setPhase({
        kind: "ready",
        share,
        images: createShareImages(retries.store),
        extensions: [
          SchemaFloor.configure({
            floor:
              info.kind === "ok" ? info.minDesktopSchema : SHARE_SCHEMA_FLOOR,
          }),
        ],
        comments: info.kind === "ok" ? info.comments : "off",
      });
    })();
    return () => {
      controller.abort();
      share?.destroy();
      stopImages();
    };
  }, [link]);

  if (phase.kind === "ready") {
    return (
      <LiveShare
        link={link}
        share={phase.share}
        images={phase.images}
        extensions={phase.extensions}
        commentsMode={phase.comments}
      />
    );
  }
  return (
    <div className="app-shell share-view">
      <ShareBar link={link} connection={{ kind: "connecting" }} />
      {phase.kind === "message" ? (
        <p className="share-message" role="alert">
          {phase.text}
        </p>
      ) : (
        <SkeletonEditorBody>
          <SkeletonDocument />
        </SkeletonEditorBody>
      )}
    </div>
  );
}
