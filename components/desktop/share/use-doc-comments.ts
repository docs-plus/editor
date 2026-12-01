"use client";

/**
 * The comments a desktop document takes (comments design §6.3, P4.11): a
 * Local document's are the owner's; a live one's follow its share. The
 * sharer manages every thread, an edit link comments, and a view link
 * reads them only ("You can read this document and its comments. Ask for
 * an edit link to comment."). The server backstops the view role
 * (`connection.readOnly`); this is the client gate's input.
 *
 * The lineage keys this device's author id in the document (SEC-002). Main
 * answers it only to the window holding the document, so it is asked once
 * the document's content is loaded here.
 */
import { useEffect, useMemo, useState } from "react";

import type { DocumentComments } from "@/components/document-editor/comments-mount";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { DocSession } from "@/lib/platform/doc-session";
import type { SyncState } from "@/lib/sync/doc-sync-state";

import { seenStorageFor } from "./seen-storage";

/** The kind and role comments take from a document's sync state. */
export function commentAccess(
  state: SyncState,
  owner: boolean,
): Pick<DocumentComments, "kind" | "role"> {
  if (state.kind === "local") return { kind: "local", role: "owner" };
  // A view-only share is read-only for its sharer too (P4.4c).
  const viewOnly =
    state.kind === "view_only" ||
    (state.kind === "shares_off" && state.resume.kind === "view_only");
  if (viewOnly) return { kind: "share", role: "view" };
  return { kind: "share", role: owner ? "owner" : "edit" };
}

/** The document's lineage once this window holds it, else null. */
function useLineage(
  bridge: TinydocyBridge | undefined,
  session: DocSession,
  docId: string | null,
): string | null {
  const [lineage, setLineage] = useState<{ docId: string; value: string }>();
  useEffect(() => {
    if (!bridge || !docId) return;
    const handle = session.open(docId);
    let asked = false;
    let gone = false;
    const ask = () => {
      if (asked || !handle.getState().ready) return;
      asked = true;
      void bridge
        .invoke("doc.lineage", { docId })
        .then((result) => {
          if (!gone && result.ok)
            setLineage({ docId, value: result.value.lineage });
        })
        .catch(() => undefined);
    };
    const off = handle.subscribe(ask);
    ask();
    return () => {
      gone = true;
      off();
      handle.release();
    };
  }, [bridge, session, docId]);
  return lineage && lineage.docId === docId ? lineage.value : null;
}

export function useDocComments(
  bridge: TinydocyBridge | undefined,
  session: DocSession,
  docId: string | null,
  live: { state: SyncState; owner: boolean },
): DocumentComments | undefined {
  const lineage = useLineage(bridge, session, docId);
  const { kind, role } = commentAccess(live.state, live.owner);
  // The New dot is desktop only (§11.9): one record per document.
  const seen = useMemo(() => (docId ? seenStorageFor(docId) : null), [docId]);
  return useMemo(
    () => (lineage && seen ? { lineage, kind, role, seen } : undefined),
    [lineage, kind, role, seen],
  );
}
