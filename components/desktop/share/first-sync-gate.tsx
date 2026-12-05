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
 */
import {
  type PropsWithChildren,
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";

import {
  SkeletonDocument,
  SkeletonEditorBody,
} from "@/components/app-skeleton/app-skeleton";
import type { DocHandle, DocSession } from "@/lib/platform/doc-session";
import { useDocSession } from "@/lib/platform/doc-session-context";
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

/** Whether `docId`'s editor must wait; true until the handle is open. */
export function useAwaitsFirstContent(
  session: DocSession,
  docId: string,
): boolean {
  const [handle, setHandle] = useState<DocHandle | null>(null);
  // Before paint, so a document that needn't wait shows no extra frame.
  useLayoutEffect(() => {
    const opened = session.open(docId);
    setHandle(opened);
    return opened.release;
  }, [session, docId]);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!handle) return () => {};
      const fragment = handle.doc.getXmlFragment(EDITOR_FRAGMENT_NAME);
      const changed = () => listener();
      const off = handle.subscribe(listener);
      fragment.observe(changed);
      return () => {
        off();
        fragment.unobserve(changed);
      };
    },
    [handle],
  );
  return useSyncExternalStore(
    subscribe,
    () => (handle ? awaitsFirstContent(handle) : true),
    () => true,
  );
}

/** `children` (the editor), or the skeleton while `docId` must wait. */
export function FirstSyncGate({
  docId,
  children,
}: PropsWithChildren<{ docId: string }>) {
  if (useAwaitsFirstContent(useDocSession(), docId)) {
    return (
      <SkeletonEditorBody>
        <SkeletonDocument />
      </SkeletonEditorBody>
    );
  }
  return children;
}
