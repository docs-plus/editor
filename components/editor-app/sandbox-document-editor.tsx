"use client";

/**
 * The web's editor chunk: `DocumentEditor` under a `DocSession`. `EditorApp`
 * loads this module lazily, in place of the editor, so the adapter, the
 * context and the chip travel with the editor's chunk instead of the first
 * load (same first paint, no extra chunk). `components/document-editor/`
 * imports no adapter and nothing that reads `collab-session`; the desktop
 * and library roots wrap it with their own session and chip (architecture
 * §3.3).
 *
 * The `/s/` share view (P4.3) loads this same module for
 * {@link WebDocumentEditor} with its own session: a second module importing
 * `DocumentEditor` from another lazy root would make Turbopack split the
 * editor into more, smaller chunks shared by both (+2.6 KB gz measured on
 * the sandbox's group), so the web keeps one editor entry.
 */
import type { ComponentProps } from "react";

import { DocumentEditor } from "@/components/document-editor/document-editor";
import { CollabStatusGroup } from "@/components/tiptap-ui/user-identity-button";
import type { DocSession } from "@/lib/platform/doc-session";
import { DocSessionProvider } from "@/lib/platform/doc-session-context";
import { sandboxDocSession } from "@/lib/platform/web/sandbox-doc-session";

/**
 * For `?doc=` links (`useSandboxDocLinks` in `editor-app.tsx`): handed
 * over from this chunk, where the outline already brings it, so the shell
 * never imports editor code.
 */
export { goToHeading } from "@/lib/heading-navigation";

/** One element for every render: the editor's props stay referentially stable. */
const STATUS_CHIP = <CollabStatusGroup />;

export function SandboxDocumentEditor(
  props: ComponentProps<typeof DocumentEditor>,
) {
  return (
    <DocSessionProvider value={sandboxDocSession}>
      <DocumentEditor {...props} statusChip={STATUS_CHIP} />
    </DocSessionProvider>
  );
}

/** `DocumentEditor` under another web `DocSession` (the `/s/` view's). */
export function WebDocumentEditor({
  session,
  ...props
}: ComponentProps<typeof DocumentEditor> & { session: DocSession }) {
  return (
    <DocSessionProvider value={session}>
      <DocumentEditor {...props} />
    </DocSessionProvider>
  );
}
