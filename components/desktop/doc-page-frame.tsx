"use client";

import { type ReactNode, useEffect, useSyncExternalStore } from "react";

import { PageFrame, type PageFrameState } from "@/components/prefs/page-frame";
import {
  docWidthOf,
  hasDocWidths,
  loadDocWidth,
  showDocument,
  subscribeDocWidths,
} from "@/lib/prefs/doc-width";

/**
 * The page frame of a library document (preferences design §5.8 "Read
 * before mount"): it reads the document's own width first and mounts the
 * editor once it knows it, so the card never jumps. It also tells the page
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
  useEffect(() => {
    void loadDocWidth(docId);
    showDocument(docId);
    return () => showDocument(null);
  }, [docId]);
  const ready = width !== undefined || !hasDocWidths();
  return (
    <PageFrame docWidth={width ?? undefined}>
      {(state) => (ready ? children(state) : null)}
    </PageFrame>
  );
}
