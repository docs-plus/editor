"use client";

/**
 * Linked from in the packaged app (LK4): the shared `LinkedFrom` section,
 * placed inside the document's page card after the last block
 * (search-linking §5) through a portal into the card (the editor's
 * `.document-editor-content`), so the editor chunk gains nothing. A row
 * opens its source in this window, then goes to its section once that
 * document's editor is on screen (`openAtHeading`: the heading at the top,
 * one announcement).
 */
import type { Editor } from "@tiptap/core";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { useLibrary } from "@/components/library/library-context";
import { LinkedFrom } from "@/components/library/linked-from";
import { announce } from "@/lib/announce";
import { goToHeading } from "@/lib/heading-navigation";
import { openAtHeading } from "@/lib/links/link-host";
import type { BacklinkSource } from "@/lib/platform/backlinks";
import type { LibraryIndex } from "@/lib/platform/document-index";

/** How long a section waits for its document's editor to appear. */
const EDITOR_WAIT_MS = 5_000;

const cardOf = (docId: string) =>
  document.querySelector<HTMLElement>(
    `.dk-doc[data-document-id="${CSS.escape(docId)}"] .document-editor-content`,
  );

/**
 * The page card of `docId`'s editor, once it renders. While it is missing
 * (the skeleton before the first load) a `MutationObserver` watches that
 * document's `.dk-doc` subtree; once found it stops, so typing (a DOM
 * mutation per transaction) costs nothing here. A remounted editor gets a
 * new shell view (`DesktopLinkedFrom` is keyed by the document), which
 * looks again.
 */
function usePageCard(docId: string): HTMLElement | null {
  const [card, setCard] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const found = cardOf(docId);
    if (found) {
      setCard(found);
      return;
    }
    const root =
      document.querySelector(
        `.dk-doc[data-document-id="${CSS.escape(docId)}"]`,
      ) ?? document.querySelector(".dk-main");
    if (!root) return;
    const observer = new MutationObserver(() => {
      const next = cardOf(docId);
      if (!next) return;
      observer.disconnect();
      setCard(next);
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [docId]);
  return card?.isConnected ? card : null;
}

/** `docId`'s editor, once its view is on screen; null after the wait. */
function editorOf(docId: string): Promise<Editor | null> {
  const started = performance.now();
  return new Promise((resolve) => {
    const check = () => {
      const dom = cardOf(docId)?.querySelector(".ProseMirror") as
        | (HTMLElement & { editor?: Editor })
        | null;
      if (dom?.editor && !dom.editor.isDestroyed) return resolve(dom.editor);
      if (performance.now() - started > EDITOR_WAIT_MS) return resolve(null);
      requestAnimationFrame(check);
    };
    check();
  });
}

export function DesktopLinkedFrom({
  docId,
  index,
  source,
}: {
  docId: string;
  index: LibraryIndex;
  source: BacklinkSource;
}) {
  const card = usePageCard(docId);
  const { actions } = useLibrary();
  if (!card) return null;
  return createPortal(
    <LinkedFrom
      index={index}
      source={source}
      docId={docId}
      onOpen={(id, tocId, title) => {
        actions.open(id, "current");
        if (!tocId) return;
        void editorOf(id).then((editor) => {
          if (editor)
            void openAtHeading(editor, tocId, { title, goToHeading, announce });
        });
      }}
    />,
    card,
  );
}
