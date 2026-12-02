"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type * as Y from "yjs";

import type {
  CommentsLayerProps,
  CommentsRequest,
} from "@/components/comments/comments-layer";
import {
  lazySurface,
  loadIdentityDialog,
} from "@/components/smart-toolbar/lazy-surface";
import type { CommentsController } from "@/extensions/comments/comments-controller";
import { mountComments } from "@/extensions/comments/comments-loader";
import {
  type CommentDocumentKind,
  type CommentRole,
  type CommentsFeature,
  canComment,
} from "@/lib/comments/permissions";
import type { SeenStorage } from "@/lib/comments/seen";
import { onUiIntent } from "@/lib/editor-actions/ui-intents";
import { isMac } from "@/lib/shortcuts";
import {
  CARET_COLORS,
  getUserIdentity,
  saveUserIdentity,
} from "@/lib/user-identity";

/**
 * What a host that knows the document passes to turn comments on (comments
 * design §6.3): a Local or library document, or a live share. The web
 * sandbox and the Playground pass nothing.
 */
export interface DocumentComments {
  /** The document's frozen lineage: keys this browser's author id (SEC-002). */
  lineage: string;
  kind: CommentDocumentKind;
  role: CommentRole;
  /**
   * The server's comments switch for a share (`/api/info`), or the test
   * hook's stand-in for `NEXT_PUBLIC_COMMENTS`; defaults to the build's.
   */
  feature?: CommentsFeature;
  /**
   * Where the New dot's record lives (§11.9): the desktop passes one per
   * document; the web `/s/` view has none and shows no dot. Keep one
   * object per document.
   */
  seen?: SeenStorage;
}

const loadLayer = () =>
  import("@/components/comments/comments-layer").then(
    (module) => module.CommentsLayer,
  );
const LazyCommentsLayer = /* @__PURE__ */ lazySurface(
  loadLayer,
  undefined,
  "comments",
);

const IDENTITY: CommentsLayerProps["identity"] = {
  current: getUserIdentity,
  save: saveUserIdentity,
  colors: CARET_COLORS,
  load: loadIdentityDialog,
};

/**
 * Hide Comments in this tab (`sessionStorage` `tinydocy-window`, written by
 * the layer's `components/comments/hidden.ts`). Read inline: a module both
 * this chunk and the lazy layer import would split the editor chunk.
 */
function hiddenInThisTab(): boolean {
  try {
    const slot = JSON.parse(sessionStorage.getItem("tinydocy-window") ?? "{}");
    return slot?.v === 1 && slot.hideComments === true;
  } catch {
    return false;
  }
}

/** The sharer, or the owner of a Local or library document (§6.1). */
const managesAll = ({ role, kind }: { role: CommentRole; kind: string }) =>
  role === "owner" || (kind !== "share" && role !== "view");

/**
 * Comments on one editor (P4.10): mounts the comments core
 * (`mountComments`) and, once its controller attaches, the lazy comments
 * layer (draft card, rail, markers, panel). The editor shell renders it
 * only when the build has comments on, so the web sandbox carries none of
 * it. The comment intents (`comment.add`, the panel, next and previous,
 * Hide Comments) are handled here, so a Comment command loads the layer.
 * ⌥⌘M and ⌥⌘⇧M are macOS only (Ctrl+Alt+M is AltGr+M on German layouts).
 */
export function CommentsMount({
  editor,
  ydoc,
  comments,
  readOnlyReason,
}: {
  editor: Editor;
  ydoc: Y.Doc;
  comments: DocumentComments;
  /** Why the document is read-only: `"reading"` still allows comments. */
  readOnlyReason: string | null;
}) {
  const gate = { ...comments, readOnlyReason };
  const gateRef = useRef(gate);
  gateRef.current = gate;
  const [controller, setController] = useState<CommentsController | null>(null);

  // `canComment()` now, on the pane, for surfaces that must follow a role
  // change at once (the phone's 💬 cell): the editor's action context
  // re-checks the gate only on the next editor change.
  const allowed = canComment(gate);
  useLayoutEffect(() => {
    const pane = editor.view.dom.closest(".document-editor-wrapper");
    pane?.setAttribute("data-can-comment", String(allowed));
  }, [editor, allowed]);
  useLayoutEffect(
    () => () =>
      editor.view.dom
        .closest(".document-editor-wrapper")
        ?.removeAttribute("data-can-comment"),
    [editor],
  );
  const [request, setRequest] = useState<CommentsRequest | null>(null);

  useEffect(() => {
    void loadLayer();
    const mounted = mountComments(editor, {
      doc: ydoc,
      lineage: comments.lineage,
      canComment: () => canComment(gateRef.current),
      canManageAll: () => managesAll(gateRef.current),
      onAttach: (attached) => {
        // Hide Comments applies before the first paint, not once the layer
        // loads (it owns the slot; read here inline so no module is shared).
        if (hiddenInThisTab()) attached.setHidden(true);
        setController(attached);
      },
    });
    const offIntent = onUiIntent(editor, (intent) => {
      if (!intent.type.startsWith("comment")) return false;
      setRequest((last) => ({ intent, seq: (last?.seq ?? 0) + 1 }));
      void mounted.controller();
      return true;
    });
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || !event.altKey || event.code !== "KeyM") return;
      // Not from a dialog (a confirm, the identity field) or another editor.
      const target = event.target as Element | null;
      if (target?.closest?.('[role="dialog"], [role="alertdialog"]')) return;
      if (
        target?.closest?.(".ProseMirror") &&
        !editor.view.dom.contains(target)
      ) {
        return;
      }
      event.preventDefault();
      setRequest((last) => ({
        intent: { type: event.shiftKey ? "comments.panel" : "comment.add" },
        seq: (last?.seq ?? 0) + 1,
      }));
      void mounted.controller();
    };
    const keys = isMac();
    if (keys) document.addEventListener("keydown", onKey);
    let unhook: (() => void) | undefined;
    if (process.env.NODE_ENV !== "production" && window.__COMMENTS_TEST) {
      void import("./comments-test-hooks").then((hooks) => {
        unhook = hooks.installCommentsTestHooks(editor, ydoc, mounted);
      });
    }
    return () => {
      offIntent();
      if (keys) document.removeEventListener("keydown", onKey);
      unhook?.();
      mounted.unmount();
      setController(null);
    };
  }, [editor, ydoc, comments.lineage]);

  return controller ? (
    <LazyCommentsLayer
      {...({
        editor,
        controller,
        request,
        canComment: () => canComment(gateRef.current),
        manageAll: managesAll(gate),
        shared: comments.kind === "share",
        role: comments.role,
        readOnlyReason,
        serverReadOnly: comments.feature === "readonly",
        identity: IDENTITY,
        mac: isMac(),
        seen: comments.seen,
      } satisfies CommentsLayerProps)}
    />
  ) : null;
}
