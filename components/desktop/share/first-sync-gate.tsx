"use client";

/**
 * Holds a joined document's editor until there is something to edit (P4.5).
 *
 * A join opens ready but not authoritative, with an empty document, until
 * its first sync (`local-session`'s `awaitsFirstSync`). The editor must not
 * mount on that empty fragment: Tiptap's Yjs binding writes the editor's own
 * empty title and paragraph into the fragment on the first view update
 * (a focus, presence arriving), and the server's content then lands beside
 * it, leaving an untitled document with the shared title below an empty
 * one. The skeleton stays until the first sync (or the join ends) or the
 * server's content is in. Every other document is ready and authoritative
 * at once, so it never waits here.
 *
 * - Once lifted it stays open: nothing is observed for the rest of the
 *   document's life.
 * - While it waits, a banner says why, in the status chip's words
 *   (Joining, Offline, Paused and its reason), with Cancel: the chip is in
 *   the titlebar, and a join that never connects must not look like a page
 *   that is just slow.
 * - A document the library doesn't list yet (joined or made a moment ago)
 *   also keeps the skeleton until it is listed (#446), rather than the
 *   shell calling it trashed; at most {@link UNLISTED_WAIT_MS}, since
 *   `doc.open` already found it: a library reload that failed must not
 *   leave the window on a skeleton with nothing to say.
 */
import {
  type PropsWithChildren,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

import {
  SkeletonDocument,
  SkeletonEditorBody,
} from "@/components/app-skeleton/app-skeleton";
import { present } from "@/components/desktop/status-chip/present";
import { Button } from "@/components/ui/button";
import type { DocHandle, DocSession } from "@/lib/platform/doc-session";
import { useDocSession } from "@/lib/platform/doc-session-context";
import {
  HEALTHY,
  isJoining,
  JOINING,
  type SyncState,
} from "@/lib/sync/doc-sync-state";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

/** Loaded, not confirmed by the server yet, and still empty. */
export function awaitsFirstContent(handle: DocHandle): boolean {
  const state = handle.getState();
  return (
    state.ready &&
    !state.authoritative &&
    handle.doc.getXmlFragment(EDITOR_FRAGMENT_NAME).length === 0
  );
}

/** Loaded (or failed), and no join's first sync to wait for. */
function mayShow(handle: DocHandle): boolean {
  const state = handle.getState();
  return (state.ready || state.error !== null) && !awaitsFirstContent(handle);
}

/**
 * Whether `docId`'s editor must wait: null until the handle is open, then
 * {@link awaitsFirstContent} until the document is loaded and needn't
 * wait, and from then on false for good.
 */
export function useAwaitsFirstContent(
  session: DocSession,
  docId: string,
): boolean | null {
  const [waiting, setWaiting] = useState<boolean | null>(null);
  // Before paint, so a document that needn't wait shows no extra frame.
  useLayoutEffect(() => {
    const handle = session.open(docId);
    const fragment = handle.doc.getXmlFragment(EDITOR_FRAGMENT_NAME);
    let offState: (() => void) | null = null;
    let watching = true;
    const check = () => {
      if (!watching) return;
      setWaiting(awaitsFirstContent(handle));
      if (mayShow(handle)) stop();
    };
    const stop = () => {
      if (!watching) return;
      watching = false;
      offState?.();
      fragment.unobserve(check);
    };
    offState = handle.subscribe(check);
    fragment.observe(check);
    check();
    return () => {
      stop();
      handle.release();
    };
  }, [session, docId]);
  return waiting;
}

/** The join's state, as the gate shows it while it waits. */
export type JoinWait = {
  state: SyncState;
  /** The share was read: until then the state is a placeholder. */
  resolved: boolean;
  cancel(): void;
};

/**
 * The banner's words: the chip's popover for a join (Joining, Offline,
 * Paused before the first sync), else Joining's, since only a join waits.
 */
export function joinWaitText(join: JoinWait | undefined): string {
  const sync = join?.resolved && isJoining(join.state) ? join.state : JOINING;
  return present({ sync, readOnly: null, health: HEALTHY, title: "" }).popover;
}

function JoinWaitBanner({ join }: { join?: JoinWait }) {
  const text = joinWaitText(join);
  // Cancel only once the join is known: before that it would do nothing.
  const cancel = join?.resolved && isJoining(join.state) ? join.cancel : null;
  return (
    <section
      className="dk-banner dk-banner--joining"
      aria-label="Live document"
      data-testid="first-sync-banner"
    >
      <p className="dk-banner__text" role="status" dir="auto">
        {text}
      </p>
      {cancel ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="dk-banner__action"
          onClick={cancel}
        >
          Cancel joining
        </Button>
      ) : null}
    </section>
  );
}

/** How long an unlisted document waits for the library at most (#446). */
export const UNLISTED_WAIT_MS = 2_000;

/**
 * `children` (the editor), or the skeleton while `docId` must wait: for
 * its first content, or while `unlisted`, until the library first lists
 * it or `unlistedWaitMs` pass (#446). Once past that it never waits for
 * the library again.
 */
export function FirstSyncGate({
  docId,
  join,
  unlisted = false,
  unlistedWaitMs = UNLISTED_WAIT_MS,
  children,
}: PropsWithChildren<{
  docId: string;
  join?: JoinWait;
  unlisted?: boolean;
  /** Tests shorten the wait. */
  unlistedWaitMs?: number;
}>) {
  const waiting = useAwaitsFirstContent(useDocSession(), docId);
  const [listed, setListed] = useState(!unlisted);
  if (!unlisted && !listed) setListed(true);
  useEffect(() => {
    if (listed) return;
    const timer = setTimeout(() => setListed(true), unlistedWaitMs);
    return () => clearTimeout(timer);
  }, [listed, unlistedWaitMs]);
  // The skeleton never re-renders for a banner change.
  const skeleton = useMemo(
    () => (
      <SkeletonEditorBody>
        <SkeletonDocument />
      </SkeletonEditorBody>
    ),
    [],
  );
  if (waiting === false && listed) return children;
  return (
    <>
      {waiting ? <JoinWaitBanner join={join} /> : null}
      {skeleton}
    </>
  );
}
