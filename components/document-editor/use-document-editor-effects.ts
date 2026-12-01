"use client";

import type { JSONContent } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import { useEffect, useRef } from "react";
import type * as Y from "yjs";

import { preloadSurfaces } from "@/components/smart-toolbar/lazy-surface";
import {
  isHeadingFilterKey,
  isHeadingFilterTarget,
} from "@/components/tiptap-ui/heading-filter/heading-filter-key";
import { loadMarkdownPaste } from "@/extensions/markdown-paste";
import { PLAYGROUND_ID } from "@/lib/constants";
import { getUserIdentity } from "@/lib/user-identity";

interface UseDocumentEditorEffectsOptions {
  editor: Editor | null;
  ydoc: Y.Doc;
  documentId: string;
  playgroundRegenerateTrigger?: number;
  /** The server has confirmed the document (seeding waits for it). */
  serverSynced: boolean;
  toggleFilterBar: () => void;
  generatePlaygroundContent: () => JSONContent;
  defaultContent: JSONContent;
}

export function useDocumentEditorEffects({
  editor,
  ydoc,
  documentId,
  playgroundRegenerateTrigger,
  serverSynced,
  toggleFilterBar,
  generatePlaygroundContent,
  defaultContent,
}: UseDocumentEditorEffectsOptions) {
  const toggleFilterBarRef = useRef(toggleFilterBar);

  useEffect(() => {
    toggleFilterBarRef.current = toggleFilterBar;
  }, [toggleFilterBar]);

  // Dev-only Playwright hooks. Production builds keep an empty effect (the
  // branch is constant-false), and make no chunk for the dynamic import.
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" && editor) {
      window.__tiptap_editor = editor;
      // The comments perf case mounts comments, which are dark on the web.
      let unmountComments: (() => void) | null = null;
      let cancelled = false;
      if (window.__COMMENTS_PERF) {
        void import("./comments-test-hooks").then(
          ({ mountCommentsForTests }) => {
            if (!cancelled)
              unmountComments = mountCommentsForTests(editor, ydoc);
          },
        );
      }
      return () => {
        cancelled = true;
        unmountComments?.();
        delete window.__tiptap_editor;
      };
    }
  }, [editor, ydoc]);

  useEffect(() => {
    if (!editor) return;
    editor.commands.updateUser(getUserIdentity());
  }, [editor]);

  // The trigger counter outlives this editor (it lives in EditorApp), so a
  // remount must not replay a click that an earlier editor already handled.
  const handledRegenerateRef = useRef(playgroundRegenerateTrigger ?? 0);
  useEffect(() => {
    if (
      !editor ||
      documentId !== PLAYGROUND_ID ||
      !playgroundRegenerateTrigger ||
      playgroundRegenerateTrigger <= handledRegenerateRef.current
    ) {
      return;
    }
    handledRegenerateRef.current = playgroundRegenerateTrigger;
    editor.commands.setContent(generatePlaygroundContent());
  }, [
    editor,
    documentId,
    playgroundRegenerateTrigger,
    generatePlaygroundContent,
  ]);

  // Seed only once the server has answered: an empty doc rendered offline
  // (or from a stale copy) may already have content on the server.
  useEffect(() => {
    if (!editor || !ydoc || !serverSynced) return;
    const fragment = ydoc.getXmlFragment("default");
    if (fragment.length > 0) return;
    const content =
      documentId === PLAYGROUND_ID
        ? generatePlaygroundContent()
        : defaultContent;
    // The seed is not a user edit: Undo must not be able to wipe it.
    editor.chain().setMeta("addToHistory", false).setContent(content).run();
  }, [
    editor,
    ydoc,
    serverSynced,
    documentId,
    generatePlaygroundContent,
    defaultContent,
  ]);

  // After the first server sync, fetch the lazy surfaces, the formatting
  // engine and the announcer when idle, so the service worker has them for
  // offline use (`preloadSurfaces`).
  useEffect(() => {
    if (!serverSynced) return;
    (window.requestIdleCallback ?? setTimeout)(() => {
      preloadSurfaces();
      void loadMarkdownPaste();
    });
  }, [serverSynced]);

  // ⌘⇧F on any layout, wherever Find's keys work (`heading-filter-key.ts`);
  // the filter's own field closes the bar itself.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !isHeadingFilterKey(event) ||
        !isHeadingFilterTarget(event.target)
      ) {
        return;
      }
      event.preventDefault();
      toggleFilterBarRef.current();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
