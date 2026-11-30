import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { HyperMultimediaKit } from "@docs.plus/extension-hypermultimedia";
import { Indent } from "@docs.plus/extension-indent";
import { InlineCode } from "@docs.plus/extension-inline-code";
import type { Extension, JSONContent } from "@tiptap/core";
import { Editor } from "@tiptap/core";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { TableOfContents } from "@tiptap/extension-table-of-contents";
import { TextAlign } from "@tiptap/extension-text-align";
import { UniqueID } from "@tiptap/extension-unique-id";
import { StarterKit } from "@tiptap/starter-kit";

import { BlockDirection } from "@/extensions/block-direction/block-direction";
import { HeadingFilter } from "@/extensions/heading-filter";
import { HeadingFold, headingFoldPluginKey } from "@/extensions/heading-fold";
import { HeadingScale } from "@/extensions/heading-scale";
import { PasteRuleBudget } from "@/extensions/paste-rule-budget";
import { FontSize, TextColor } from "@/extensions/text-style-marks";
import { TitleDocument } from "@/extensions/title-document";
import { TokenHighlight } from "@/extensions/token-highlight";
import { lowlight } from "@/lib/lowlight";

export const DEFAULT_EXTENSIONS = [
  StarterKit.configure({
    document: false,
    horizontalRule: false,
    codeBlock: false,
    link: false,
    code: false,
    trailingNode: { node: "paragraph" },
  }),
  Hyperlink,
  InlineCode,
  Indent,
  CodeBlockLowlight.configure({ lowlight }),
  TitleDocument,
  TableOfContents,
  HeadingScale,
  HeadingFold.configure({
    documentId: "test",
    storageKeyPrefix: "tinydocy-folds-",
  }),
  HeadingFilter.configure({
    foldAdapter: {
      getFoldedIds: (state) =>
        headingFoldPluginKey.getState(state)?.foldedIds ?? new Set(),
      setTemporaryFolds: (tr, ids) =>
        tr.setMeta(headingFoldPluginKey, {
          type: "set",
          ids,
          persist: false,
        }),
      restoreFolds: (tr, savedIds) =>
        tr.setMeta(headingFoldPluginKey, {
          type: "set",
          ids: savedIds,
          persist: true,
        }),
    },
  }),
  HorizontalRule,
  TextAlign.configure({ types: ["heading", "paragraph"] }),
  BlockDirection,
  TokenHighlight.configure({ multicolor: true }),
  HyperMultimediaKit,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit,
  UniqueID.configure({ types: ["heading"] }),
  // After every existing mark, as in document-editor-config.ts.
  TextColor,
  FontSize,
  PasteRuleBudget,
] as Extension[];

export interface CreateTestEditorOptions {
  content?: JSONContent;
  extensions?: Extension[];
}

/**
 * Factory for creating a headless Tiptap Editor for unit tests.
 * Uses the TinyDocy extension chain minus DOM-dependent features
 * (HeadingDrag, Collaboration, Placeholder, etc.).
 */
export function createTestEditor(
  options: CreateTestEditorOptions = {},
): Editor {
  const { content, extensions = DEFAULT_EXTENSIONS } = options;
  const element =
    typeof document !== "undefined" ? document.createElement("div") : null;
  return new Editor({
    element,
    content,
    extensions,
  });
}
