"use client";

/**
 * The comments a desktop document takes (comments design §6.3, P4.11): a
 * Local document's are the owner's; a live one's follow its share. The
 * sharer manages every thread, an edit link comments, and a view link
 * reads them only ("You can read this document and its comments. Ask for
 * an edit link to comment."). The server backstops the view role
 * (`connection.readOnly`); this is the client gate's input.
 *
 * Comments mount only once the role is known (#355 review): "not loaded
 * yet" is never Local, or a view link would get the owner's rights, and
 * its writes would miss the offline-edit tracking a downgrade forks.
 *
 * The lineage keys this device's author id in the document (SEC-002). Main
 * answers it, with the stored share, only to the window holding the
 * document, so it is asked once the document's content is loaded here, and
 * asked again with backoff if that fails.
 */
import { useEffect, useMemo, useState } from "react";

import type { DocumentComments } from "@/components/document-editor/comments-mount";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { DocSession } from "@/lib/platform/doc-session";
import type { SyncState } from "@/lib/sync/doc-sync-state";

import { seenStorageFor } from "./seen-storage";

/** The share row as stored, from `doc.lineage`. */
export type StoredShare = { role: "edit" | "view"; owner: boolean } | null;

type Access = Pick<DocumentComments, "kind" | "role">;

const VIEW: Access = { kind: "share", role: "view" };

/**
 * The kind and role comments take, or null while unknown.
 *
 * - Unresolved live state: null (not mounted).
 * - Sharing off in main (`enabled` false): the stored share decides; a
 *   document with one reads only, since nothing it writes can sync.
 * - Otherwise the live state: Local is the owner's; view-only (also while
 *   the server has sharing off) and a view link read only; the sharer
 *   manages; an edit link comments.
 */
export function commentAccess(
  stored: StoredShare,
  live: {
    state: SyncState;
    owner: boolean;
    enabled: boolean;
    resolved: boolean;
  },
): Access | null {
  if (!live.resolved) return null;
  if (!live.enabled) return stored ? VIEW : { kind: "local", role: "owner" };
  const { state } = live;
  if (state.kind === "local") return { kind: "local", role: "owner" };
  if (
    state.kind === "view_only" ||
    state.kind === "shares_off" ||
    stored?.role === "view"
  ) {
    return VIEW;
  }
  return { kind: "share", role: live.owner ? "owner" : "edit" };
}

/** Waits before the next `doc.lineage` try: 0.5 s, doubling, at most 30 s. */
export function lineageRetryMs(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** attempt);
}

/** At most this many tries per document open. */
const MAX_LINEAGE_TRIES = 8;

type Loaded = { docId: string; lineage: string; share: StoredShare };

/** The document's lineage and stored share once this window holds it. */
function useLineage(
  bridge: TinydocyBridge | undefined,
  session: DocSession,
  docId: string | null,
): Loaded | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!bridge || !docId) return;
    const handle = session.open(docId);
    let asking = false;
    let done = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ask = () => {
      if (done || asking || timer || !handle.getState().ready) return;
      asking = true;
      void bridge
        .invoke("doc.lineage", { docId })
        .then(
          (result) => (result.ok ? result.value : null),
          () => null,
        )
        .then((value) => {
          asking = false;
          if (done) return;
          if (value) {
            done = true;
            setLoaded({ docId, ...value });
          } else if (++tries < MAX_LINEAGE_TRIES) {
            timer = setTimeout(
              () => {
                timer = null;
                ask();
              },
              lineageRetryMs(tries - 1),
            );
          }
        });
    };
    // Also on each state change, for a document that becomes ready later;
    // a retry already waiting keeps its backoff (state changes never
    // skip it).
    const off = handle.subscribe(ask);
    ask();
    return () => {
      done = true;
      if (timer) clearTimeout(timer);
      off();
      handle.release();
    };
  }, [bridge, session, docId]);
  return loaded && loaded.docId === docId ? loaded : null;
}

export function useDocComments(
  bridge: TinydocyBridge | undefined,
  session: DocSession,
  docId: string | null,
  live: {
    state: SyncState;
    owner: boolean;
    enabled: boolean;
    resolved: boolean;
  },
): DocumentComments | undefined {
  const loaded = useLineage(bridge, session, docId);
  const access = loaded ? commentAccess(loaded.share, live) : null;
  const kind = access?.kind;
  const role = access?.role;
  // The New dot is desktop only (§11.9): one record per document.
  const seen = useMemo(() => (docId ? seenStorageFor(docId) : null), [docId]);
  const lineage = loaded?.lineage;
  return useMemo(
    () =>
      lineage && seen && kind && role
        ? { lineage, kind, role, seen }
        : undefined,
    [lineage, kind, role, seen],
  );
}
