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
import { useEffect, useState, useSyncExternalStore } from "react";

import {
  SkeletonDocument,
  SkeletonEditorBody,
} from "@/components/app-skeleton";
import type { ImageStoreHost } from "@/components/document-editor/image-store-host";
import { PageFrame } from "@/components/prefs/page-frame";
import { createShareImages } from "@/components/share/share-images";
import { ShareReportLink } from "@/components/share/share-report";
import { SchemaFloor } from "@/extensions/schema-floor/schema-floor";
import { getHocuspocusWsUrl } from "@/lib/hocuspocus";
import { createShareBlobStore } from "@/lib/platform/web/share-blob-store";
import {
  createShareSession,
  type ShareConnection,
  type ShareSession,
} from "@/lib/platform/web/share-doc-session";
import type { HandoffLink } from "@/lib/sharing/handoff";
import { SHARE_HEADER_COPY } from "@/lib/sharing/handoff";
import { hocusHttpOrigin } from "@/lib/sharing/hocus-http-origin";
import { fetchShareServerInfo } from "@/lib/sharing/server-info-client";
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

/** The status line under the header, or null when live. */
export function shareStatusCopy(
  connection: ShareConnection,
  role: JoinLink["role"],
): string | null {
  switch (connection.kind) {
    case "connecting":
      return "Connecting…";
    case "retrying":
      return "Can't reach this document right now. Trying again…";
    case "ended":
      return SHARE_ENDED_COPY[connection.reason];
    case "outdated":
      return "This page is out of date. Reload to keep editing.";
    case "refused":
      return "The server didn't open this document.";
    case "live":
      return connection.readOnly && role === "edit"
        ? "Editing was turned off for everyone. You can still read it."
        : null;
  }
}

type Phase =
  | { kind: "starting" }
  | { kind: "message"; text: string }
  | {
      kind: "ready";
      share: ShareSession;
      images: ImageStoreHost;
      /** The editor's host extensions: the share's `SchemaFloor`. */
      extensions: readonly AnyExtension[];
    };

function ShareBar({
  link,
  connection,
}: {
  link: JoinLink;
  connection: ShareConnection;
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
}: {
  link: JoinLink;
  share: ShareSession;
  images: ImageStoreHost;
  extensions: readonly AnyExtension[];
}) {
  const connection = useSyncExternalStore(
    share.subscribe,
    share.getConnection,
    share.getConnection,
  );
  const stopped =
    connection.kind === "ended" ||
    connection.kind === "outdated" ||
    connection.kind === "refused";
  return (
    <div className="app-shell share-view">
      <ShareBar link={link} connection={connection} />
      <PageFrame>
        {({ readOnly, outlineOverlay }) => (
          <ShareDocumentEditor
            session={share.session}
            documentId={share.docId}
            readOnly={readOnly || stopped}
            outlineOverlay={outlineOverlay}
            images={images}
            extensions={extensions}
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
    void (async () => {
      const wsUrl = getHocuspocusWsUrl();
      const origin = hocusHttpOrigin(wsUrl);
      const info = origin
        ? await fetchShareServerInfo(origin, controller.signal)
        : ({ kind: "unknown" } as const);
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
      const tokens = await deriveJoinTokens(link.role, link.secret);
      if (controller.signal.aborted) return;
      share = createShareSession({ wsUrl, shareId: link.shareId, tokens });
      const store = createShareBlobStore({
        origin: origin ?? "",
        shareId: link.shareId,
        // Either token reads images; the view one survives "view only".
        token: () => tokens.viewToken,
      });
      setPhase({
        kind: "ready",
        share,
        images: createShareImages(store),
        extensions: [
          SchemaFloor.configure({
            floor:
              info.kind === "ok" ? info.minDesktopSchema : SHARE_SCHEMA_FLOOR,
          }),
        ],
      });
    })();
    return () => {
      controller.abort();
      share?.destroy();
    };
  }, [link]);

  if (phase.kind === "ready") {
    return (
      <LiveShare
        link={link}
        share={phase.share}
        images={phase.images}
        extensions={phase.extensions}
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
