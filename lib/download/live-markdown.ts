import type { AnyExtension, Editor, JSONContent } from "@tiptap/core";
import type { MarkdownManager } from "@tiptap/markdown";
import type { Node as PMNode } from "@tiptap/pm/model";

import {
  escapeHighlightSyntax,
  MARKDOWN_RENDER_OVERRIDES,
  type MarkdownExportMeta,
  markdownFile,
} from "@/lib/headless/markdown-render";

/*
 * P2.8a's Markdown export written with the open editor (web Download,
 * P2.10): the editor's own extensions, with the export's renderers
 * (`MARKDOWN_RENDER_OVERRIDES`) applied through `.extend()`, in a manager
 * of the editor's `MarkdownManager` class and a fresh `marked` of its
 * class. Nothing here imports a package at run time, so the lazy chunk
 * that loads it shares no module with the editor's chunk group (the
 * headless extensions would, and split it). The parity test keeps it
 * byte-identical to the headless export.
 */

/** The editor's Markdown manager, as the `Markdown` extension adds it. */
type WithMarkdown = Editor & { markdown?: MarkdownManager };

type ManagerClass = new (options: {
  marked?: unknown;
  extensions: AnyExtension[];
}) => MarkdownManager;

const managers = new WeakMap<Editor, MarkdownManager>();

/**
 * A kit (StarterKit, TableKit): its children are already in the editor's
 * flat list, and the manager would flatten it again, registering the
 * stock renderers ahead of the export's.
 */
function isKit(extension: AnyExtension): boolean {
  // Lists are nodes that add their items: they stay.
  if (extension.type !== "extension") return false;
  for (
    let level: AnyExtension | null = extension;
    level;
    level = level.parent as AnyExtension | null
  ) {
    if ((level.config as { addExtensions?: unknown }).addExtensions)
      return true;
  }
  return false;
}

/** The export's manager over `editor`'s extensions, made once per editor. */
function exportManager(editor: Editor): MarkdownManager | null {
  const cached = managers.get(editor);
  if (cached) return cached;
  const live = (editor as WithMarkdown).markdown;
  if (!live) return null;
  const Manager = live.constructor as ManagerClass;
  const Marked = live.instance.constructor as new () => unknown;
  const extensions = editor.extensionManager.extensions
    .filter((extension) => !isKit(extension))
    .map((extension) => {
      const override = MARKDOWN_RENDER_OVERRIDES[extension.name];
      return override
        ? (extension.extend(override) as AnyExtension)
        : extension;
    });
  const manager = new Manager({ marked: new Marked(), extensions });
  escapeHighlightSyntax(manager);
  managers.set(editor, manager);
  return manager;
}

/**
 * The open document as the Markdown export writes it, or null when the
 * editor has no Markdown support.
 */
export function liveMarkdown(
  editor: Editor,
  meta: MarkdownExportMeta = { tags: [] },
  /** Another reading of the document (a Download's rewritten images). */
  doc: PMNode = editor.state.doc,
): string | null {
  const manager = exportManager(editor);
  if (!manager) return null;
  return markdownFile(doc, meta, (json: JSONContent) =>
    manager.serialize(json),
  );
}
