import type { Editor } from "@tiptap/core";
import type { Selection } from "@tiptap/pm/state";

import { taskItemPosAt, toggleTask } from "@/extensions/task-item/toggle-task";
import type { AnyAction, Ctx, IconComponent } from "@/lib/editor-actions/types";
import { computeContext } from "@/lib/editor-context/snapshot";
import {
  BLOCK_CONVERTIBLE_TYPES,
  prepareBlockToggle,
  selectionWithinConvertibleTypes,
} from "@/lib/editor-utils";
import { textDir } from "@/lib/i18n/dir";
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowRightLeftIcon,
  HeadingFiveIcon,
  HeadingFourIcon,
  HeadingOneIcon,
  HeadingSixIcon,
  HeadingThreeIcon,
  HeadingTwoIcon,
  IndentDecreaseIcon,
  IndentIncreaseIcon,
  ListIcon,
  ListOrderedIcon,
  ListTodoIcon,
  PilcrowLeftIcon,
  PilcrowRightIcon,
  SquareCheckIcon,
} from "@/lib/icons";
import { canToggleList, toggleList } from "@/lib/list-commands";
import {
  LIST_TYPE_CHOICE,
  type ListType,
  rememberChoice,
} from "@/lib/remembered-choice";

// --- Text style ----------------------------------------------------------

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
export type TextStyleValue = "title" | "paragraph" | `heading-${HeadingLevel}`;

export const TEXT_STYLE_LABELS: Record<TextStyleValue | "mixed", string> = {
  title: "Title",
  paragraph: "Text",
  "heading-1": "Heading 1",
  "heading-2": "Heading 2",
  "heading-3": "Heading 3",
  "heading-4": "Heading 4",
  "heading-5": "Heading 5",
  "heading-6": "Heading 6",
  mixed: "Mixed",
};

export const TITLE_STYLE_REASON = "Title is always H1.";

function styleOfBlock(
  name: string,
  level: unknown,
): Exclude<TextStyleValue, "title"> | null {
  if (name === "paragraph") return "paragraph";
  if (name === "heading") return `heading-${level as HeadingLevel}`;
  return null;
}

/**
 * The text style of the selection: "title" in the first block, the one
 * style every selected textblock shares, else "mixed". Stops at the first
 * block that differs.
 */
export function textStyleOf(ctx: Ctx): TextStyleValue | "mixed" {
  return ctx.memo("textStyle", () => {
    if (ctx.isTitle) return "title";
    const { selection, doc } = ctx.state;
    const { $from } = selection;
    if (selection.empty) {
      return (
        styleOfBlock($from.parent.type.name, $from.parent.attrs.level) ??
        "paragraph"
      );
    }
    let style: TextStyleValue | "mixed" | null = null;
    doc.nodesBetween(selection.from, selection.to, (node, pos) => {
      if (style === "mixed") return false;
      if (!node.isTextblock) return true;
      const own =
        pos === 0
          ? "title"
          : (styleOfBlock(node.type.name, node.attrs.level) ?? "paragraph");
      style = style === null || style === own ? own : "mixed";
      return false;
    });
    return style ?? "paragraph";
  });
}

/** Reads the text style at the caret of a live editor (outside a snapshot). */
export function getTextStyleValue(editor: Editor | null): TextStyleValue {
  if (!editor) return "paragraph";
  const { $from } = editor.state.selection;
  if ($from.index(0) === 0) return "title";
  return (
    styleOfBlock($from.parent.type.name, $from.parent.attrs.level) ??
    "paragraph"
  );
}

function canSetTextStyle(editor: Editor, level?: HeadingLevel): boolean {
  if (!editor.schema.nodes.heading) return false;
  if (!selectionWithinConvertibleTypes(editor, [...BLOCK_CONVERTIBLE_TYPES])) {
    return false;
  }
  const direct = level
    ? editor.can().setNode("heading", { level })
    : editor.can().setNode("paragraph");
  return direct || editor.can().clearNodes();
}

/** True when the selection starts in the title, which is always H1. */
function startsInTitle(selection: Selection): boolean {
  return selection.$from.index(0) === 0;
}

/**
 * Turns the selected list items and quote lines into a text style, lifted
 * out one by one (spec §7.2), or returns `undefined` when the selection has
 * none. Injected by `lib/editor-actions/style-lift.ts`, which the lazy
 * bubble (idle), menu, phone and palette chunks import (not "/", for its
 * 7 KB budget), so the editor chunk keeps none of it; until one loads, a
 * style shortcut or a "/" pick in a list keeps the plain `setTextStyle`.
 */
type StyleLift = (
  editor: Editor,
  value: Exclude<TextStyleValue, "title">,
) => boolean | undefined;

let styleLift: StyleLift | null = null;

/** Installs the lift (once is enough; installing again replaces it). */
export function setStyleLift(lift: StyleLift): void {
  styleLift = lift;
}

/**
 * Sets the text style of the selected blocks. Unlike `toggleHeading`,
 * picking the style every selected block already has does nothing; a mixed
 * range is converted. Selected list items and quote lines go through the
 * injected lift (`setStyleLift`) once a lazy chunk has installed it. A
 * range that starts in the title is refused.
 */
export function setTextStyle(
  editor: Editor | null,
  value: Exclude<TextStyleValue, "title">,
): boolean {
  if (!editor?.isEditable) return false;
  const { selection } = editor.state;
  if (startsInTitle(selection)) return false;
  const lifted = styleLift?.(editor, value);
  if (lifted !== undefined) return lifted;
  if (textStyleOf(computeContext(editor)) === value) return false;
  const level =
    value === "paragraph"
      ? undefined
      : (Number(value.slice(8)) as HeadingLevel);
  if (!canSetTextStyle(editor, level)) return false;
  try {
    const chain = prepareBlockToggle(editor);
    (level
      ? chain.setNode("heading", { level })
      : chain.setNode("paragraph")
    ).run();
    // A caret moves to the end of its block; a range stays selected.
    const next = editor.chain().focus();
    (selection.empty ? next.selectTextblockEnd() : next).run();
    return true;
  } catch {
    return false;
  }
}

const HEADING_ICONS: Record<HeadingLevel, IconComponent> = {
  1: HeadingOneIcon,
  2: HeadingTwoIcon,
  3: HeadingThreeIcon,
  4: HeadingFourIcon,
  5: HeadingFiveIcon,
  6: HeadingSixIcon,
};

function styleAction(
  value: Exclude<TextStyleValue, "title">,
  shortcut: string,
  icon?: IconComponent,
): AnyAction {
  const level =
    value === "paragraph"
      ? undefined
      : (Number(value.slice(8)) as HeadingLevel);
  return {
    id: level ? `style.heading${level}` : "style.paragraph",
    label: TEXT_STYLE_LABELS[value],
    group: "style",
    contexts: "any",
    icon,
    shortcut,
    markdownHint: level ? `${"#".repeat(level)} ` : undefined,
    enabled(ctx) {
      if (ctx.isTitle || startsInTitle(ctx.state.selection)) {
        return { reason: TITLE_STYLE_REASON };
      }
      if (ctx.nodeSelectionType) return { reason: "Select text to style." };
      return ctx.can(`textStyle:${value}`, (editor) =>
        canSetTextStyle(editor, level),
      )
        ? true
        : { reason: "Text styles can't go here." };
    },
    isActive: (ctx) => textStyleOf(ctx) === value,
    value: (ctx) =>
      ctx.inList
        ? "List"
        : ctx.inBlockquote
          ? "Quote"
          : TEXT_STYLE_LABELS[textStyleOf(ctx)],
    run: (editor) => setTextStyle(editor, value),
  };
}

// --- Lists ---------------------------------------------------------------

export type { ListType } from "@/lib/remembered-choice";

/** The nearest list's type at the head, or null outside a list. */
export function listTypeOf(ctx: Ctx): ListType | null {
  return ctx.memo("listType", () => {
    const { $head } = ctx.state.selection;
    for (let depth = $head.depth; depth > 0; depth -= 1) {
      const name = $head.node(depth).type.name;
      if (
        name === "bulletList" ||
        name === "orderedList" ||
        name === "taskList"
      ) {
        return name;
      }
    }
    return null;
  });
}

function listAction(
  id: string,
  type: ListType,
  label: string,
  shortcut: string,
  icon: IconComponent,
  markdownHint: string,
): AnyAction {
  return {
    id,
    label,
    group: "list",
    contexts: "any",
    icon,
    shortcut,
    markdownHint,
    enabled(ctx) {
      if (ctx.isTitle || startsInTitle(ctx.state.selection)) {
        return { reason: "Not available in the title." };
      }
      if (ctx.inCodeBlock || ctx.nodeSelectionType) {
        return { reason: "Lists can't go here." };
      }
      if (!ctx.state.schema.nodes[type]) {
        return { reason: "Not available in this version." };
      }
      // Same check as the list menu, so a heading can become a list.
      return ctx.can(`list:${type}`, (editor) => canToggleList(editor, type))
        ? true
        : { reason: "Lists can't go here." };
    },
    isActive: (ctx) => listTypeOf(ctx) === type,
    // The list menu's in-place toggle: a list of another type is retyped
    // in one step (nested lists too), so the face, menu and shortcuts agree.
    run(editor) {
      const ok = toggleList(editor, type);
      if (ok) rememberChoice(LIST_TYPE_CHOICE, type); // M9
      return ok;
    },
  };
}

/**
 * Ticks or clears the task the caret is in (#503): the keyboard's way to a
 * box, which is out of the Tab order. Bound by `KeyboardTaskItem`.
 */
const toggleTaskAction: AnyAction = {
  id: "list.toggleTask",
  label: "Toggle task",
  group: "list",
  contexts: ["list"],
  keywords: ["check", "tick", "done", "complete", "checkbox"],
  icon: SquareCheckIcon,
  shortcut: "Mod-Alt-Enter",
  enabled: (ctx) =>
    taskItemPosAt(ctx.state.selection.$from) === null
      ? { reason: "Put the caret in a task." }
      : true,
  run: (editor) => {
    editor.commands.focus();
    return toggleTask(editor);
  },
};

// --- Alignment -----------------------------------------------------------

export type TextAlign = "left" | "center" | "right" | "justify";
const ALIGNABLE = new Set(["paragraph", "heading"]);

/**
 * The alignment of the block at the head. With none stored it follows the
 * block's direction: right in a right-to-left block, else left (P2.13).
 */
export function alignOf(ctx: Ctx): TextAlign {
  const { parent } = ctx.state.selection.$head;
  const align = parent.attrs.textAlign as TextAlign | null;
  if (align) return align;
  const dir = parent.attrs.dir ?? textDir(parent.textContent);
  return dir === "rtl" ? "right" : "left";
}

function alignAction(
  value: TextAlign,
  label: string,
  shortcut: string,
  icon: IconComponent,
): AnyAction {
  return {
    id: `align.${value}`,
    label,
    group: "align",
    contexts: "any",
    icon,
    shortcut,
    enabled(ctx) {
      if (ctx.nodeSelectionType || !ALIGNABLE.has(ctx.parentType)) {
        return { reason: "Alignment works in paragraphs and headings." };
      }
      return ctx.can(`align:${value}`, (editor) =>
        editor.can().setTextAlign(value),
      )
        ? true
        : { reason: "Alignment works in paragraphs and headings." };
    },
    isActive: (ctx) => alignOf(ctx) === value,
    value: (ctx) => alignOf(ctx),
    run: (editor) => editor.chain().focus().setTextAlign(value).run(),
  };
}

// --- Text direction (P2.13) ---------------------------------------------

/** "auto" follows each block's first letter; the others are stored. */
export type BlockDir = "auto" | "ltr" | "rtl";

const DIRECTION_REASON = "Direction works in text, lists, quotes and tables.";

/** The stored direction of the block at the head ("auto" when none). */
export function blockDirOf(ctx: Ctx): BlockDir {
  return ctx.state.selection.$head.parent.attrs.dir ?? "auto";
}

/**
 * Sets (or, for "auto", clears) `dir` on every block in the selection that
 * has one: text blocks and their lists, items, quotes and cells, so a
 * list's markers move with its text. The selection's ancestors count, so
 * in a nested list it reaches the outermost list. One transaction, one
 * undo step.
 */
export function setBlockDir(editor: Editor, value: BlockDir): boolean {
  const dir = value === "auto" ? null : value;
  return editor
    .chain()
    .focus()
    .command(({ tr, state }) => {
      const before = tr.steps.length;
      for (const { $from, $to } of state.selection.ranges) {
        state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
          if (node.attrs.dir !== undefined && node.attrs.dir !== dir) {
            tr.setNodeAttribute(pos, "dir", dir);
          }
        });
      }
      return tr.steps.length > before;
    })
    .run();
}

function directionAction(
  value: BlockDir,
  label: string,
  keywords: string[],
  icon: IconComponent,
): AnyAction {
  return {
    id: `dir.${value}`,
    label,
    group: "direction",
    contexts: "any",
    icon,
    keywords: ["text direction", "bidi", ...keywords],
    enabled: (ctx) =>
      !ctx.nodeSelectionType &&
      ctx.state.selection.$head.parent.attrs.dir !== undefined
        ? true
        : { reason: DIRECTION_REASON },
    isActive: (ctx) => blockDirOf(ctx) === value,
    value: blockDirOf,
    run: (editor) => setBlockDir(editor, value),
  };
}

// --- Indent (mirrors Tab: sinkListItem → indent) -------------------------

export type IndentAction = "indent" | "outdent";

/** List item node types the schema knows, in the order Tab tries them. */
export function listItemTypes(editor: Editor): string[] {
  const { nodes } = editor.schema;
  return ["listItem", "taskItem"].filter((name) => nodes[name]);
}

const LIST_COMMAND = {
  indent: "sinkListItem",
  outdent: "liftListItem",
} as const;

function listTypeFor(editor: Editor, action: IndentAction): string | null {
  const command = LIST_COMMAND[action];
  return (
    listItemTypes(editor).find((type) => editor.can()[command](type)) ?? null
  );
}

/**
 * Mirrors the Tab / Shift+Tab chain without the table-cell moves: list item
 * sink or lift first, then the text indent.
 */
export function canApplyIndent(
  editor: Editor | null,
  action: IndentAction,
): boolean {
  if (!editor?.isEditable) return false;
  try {
    if (listTypeFor(editor, action)) return true;
    return action === "indent" ? editor.can().indent() : editor.can().outdent();
  } catch {
    return false;
  }
}

export function applyIndent(
  editor: Editor | null,
  action: IndentAction,
): boolean {
  if (!editor?.isEditable) return false;
  try {
    const type = listTypeFor(editor, action);
    const chain = editor.chain().focus();
    if (type) return chain[LIST_COMMAND[action]](type).run();
    if (!canApplyIndent(editor, action)) return false;
    return (action === "indent" ? chain.indent() : chain.outdent()).run();
  } catch {
    return false;
  }
}

function indentAction(
  action: IndentAction,
  label: string,
  shortcut: string,
  icon: IconComponent,
  reason: string,
): AnyAction {
  return {
    id: `indent.${action}`,
    label,
    group: "indent",
    contexts: "any",
    icon,
    shortcut,
    enabled: (ctx) =>
      ctx.can(`indent:${action}`, (editor) => canApplyIndent(editor, action))
        ? true
        : { reason },
    run: (editor) => applyIndent(editor, action),
  };
}

export const blockActions: readonly AnyAction[] = [
  styleAction("paragraph", "Mod-Alt-0"),
  ...([1, 2, 3, 4, 5, 6] as const).map((level) =>
    styleAction(`heading-${level}`, `Mod-Alt-${level}`, HEADING_ICONS[level]),
  ),
  listAction(
    "list.bullet",
    "bulletList",
    "Bullet list",
    "Mod-Shift-8",
    ListIcon,
    "- ",
  ),
  listAction(
    "list.ordered",
    "orderedList",
    "Numbered list",
    "Mod-Shift-7",
    ListOrderedIcon,
    "1. ",
  ),
  listAction(
    "list.task",
    "taskList",
    "Task list",
    "Mod-Shift-9",
    ListTodoIcon,
    "[ ] ",
  ),
  toggleTaskAction,
  alignAction("left", "Align left", "Mod-Shift-l", AlignLeftIcon),
  alignAction("center", "Align center", "Mod-Shift-e", AlignCenterIcon),
  alignAction("right", "Align right", "Mod-Shift-r", AlignRightIcon),
  alignAction("justify", "Justify", "Mod-Shift-j", AlignJustifyIcon),
  directionAction(
    "auto",
    "Automatic direction",
    ["auto", "first letter"],
    ArrowRightLeftIcon,
  ),
  directionAction("ltr", "Left to right", ["ltr"], PilcrowRightIcon),
  directionAction(
    "rtl",
    "Right to left",
    ["rtl", "Persian", "Arabic", "Hebrew"],
    PilcrowLeftIcon,
  ),
  indentAction(
    "outdent",
    "Outdent",
    "Shift-Tab",
    IndentDecreaseIcon,
    "Nothing to outdent here.",
  ),
  indentAction(
    "indent",
    "Indent",
    "Tab",
    IndentIncreaseIcon,
    "Indent works in paragraphs, quotes and list items.",
  ),
];
