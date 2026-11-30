"use client";

/**
 * Presence for the sandbox's document (P4.7; lazy, behind
 * `presence-mount.tsx`). It finds the document's editor as Find does,
 * through the DOM (no editor-chunk import), follows it across tab switches,
 * and reads the awareness the collaboration caret draws from: no new
 * editor option and no subscription in the editor shell. A share window
 * (P4.4) renders `PresenceBar` itself with its own `PresenceSource`
 * (`readOnly` from its link).
 */
import type { Editor } from "@tiptap/core";
import { useEffect, useMemo, useState } from "react";

import type {
  AwarenessLike,
  PresenceSource,
} from "@/lib/presence/presence-store";
import { getUserIdentity } from "@/lib/user-identity";

import { PresenceBar } from "./presence-bar";

type EditorElement = HTMLElement & { editor?: Editor };

/** How often a tab switch's new editor is looked for. */
const LOOK_MS = 500;

function documentEditor(): Editor | null {
  const dom = document.querySelector<EditorElement>(
    ".document-editor-content .ProseMirror",
  );
  const editor = dom?.editor;
  return editor && !editor.isDestroyed ? editor : null;
}

/** The awareness the collaboration caret reads, or null. */
export function awarenessOf(editor: Editor | null): AwarenessLike | null {
  const caret = editor?.extensionManager.extensions.find(
    (extension) => extension.name === "collaborationCaret",
  );
  const options = caret?.options as
    | { provider?: { awareness?: AwarenessLike } }
    | undefined;
  return options?.provider?.awareness ?? null;
}

export function SandboxPresence() {
  const [editor, setEditor] = useState<Editor | null>(null);
  useEffect(() => {
    const look = () =>
      setEditor((current) => {
        const next = documentEditor();
        return next === current ? current : next;
      });
    look();
    const timer = window.setInterval(look, LOOK_MS);
    return () => window.clearInterval(timer);
  }, []);
  const awareness = awarenessOf(editor);
  const source = useMemo<PresenceSource | null>(
    () =>
      awareness
        ? { awareness, readOnly: false, identity: getUserIdentity() }
        : null,
    [awareness],
  );
  if (!source) return null;
  return <PresenceBar source={source} editor={editor} />;
}
