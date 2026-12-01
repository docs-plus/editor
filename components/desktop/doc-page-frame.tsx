"use client";

import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";

import { PageFrame, type PageFrameState } from "@/components/prefs/page-frame";
import {
  docWidthOf,
  forgetDocWidth,
  hasDocWidths,
  loadDocWidth,
  showDocument,
  subscribeDocWidths,
} from "@/lib/prefs/doc-width";

/**
 * The page frame of a library document (preferences design §5.8 "Read
 * before mount"): it reads the document's own width first and mounts the
 * editor once it knows it (or, when the read fails, at the default), so the
 * card never jumps. It forgets the width when it stops showing the
 * document, so the next show sees another window's change. It also tells the page
 * controls which document this window shows. A width change re-renders
 * this frame only; the editor is the same element.
 */
export function DocPageFrame({
  docId,
  children,
}: {
  docId: string;
  children: (state: PageFrameState) => ReactNode;
}) {
  const width = useSyncExternalStore(
    subscribeDocWidths,
    () => docWidthOf(docId),
    () => undefined,
  );
  // The document whose first read has settled (a failed one shows the
  // default while `loadDocWidth` retries once).
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void loadDocWidth(docId).then(() => {
      if (live) setSettled(docId);
    });
    showDocument(docId);
    return () => {
      live = false;
      showDocument(null);
      // Another window may change it meanwhile: the next show reads again.
      forgetDocWidth(docId);
    };
  }, [docId]);
  const ready = width !== undefined || settled === docId || !hasDocWidths();
  return (
    <PageFrame docWidth={width ?? undefined}>
      {(state) => (ready ? children(state) : null)}
    </PageFrame>
  );
}
