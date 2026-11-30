"use client";

import type { Editor } from "@tiptap/react";
import { useRef } from "react";

import { ActionButton } from "@/components/smart-toolbar/action-button";
import { menuBody } from "@/components/smart-toolbar/lazy-menu";
import {
  ToolbarMenu,
  useMenuFocus,
  useSurfaceEditor,
} from "@/components/smart-toolbar/row/action-menu";
import { useActionView } from "@/hooks/use-editor-context";
import { CODE_LANGUAGES } from "@/lib/code-language";
import { editorActions } from "@/lib/editor-actions";
import {
  type ContextKind,
  type IconComponent,
  READ_ONLY_REASON,
} from "@/lib/editor-actions/types";
import { reasonText } from "@/lib/i18n/registry-labels";
import { t } from "@/lib/i18n/t-core";
import { Columns3Icon, LockIcon, Rows3Icon } from "@/lib/icons";

import { useSlotTarget, useToolbarHold } from "./use-slot-target";

/* The menus' items are in the menu chunk (`slot-menu-bodies.tsx`). */
const LanguageMenuItems = menuBody((bodies) => bodies.LanguageMenuItems);
const ActionMenuItems = menuBody((bodies) => bodies.ActionMenuItems);

/** Fixed width so the row never shifts as the context changes (spec §4.2). */
const SLOT_WIDTH = 168;

/** The slot's name for a context kind; none for an empty slot. */
export function slotLabel(kind: ContextKind): string | undefined {
  switch (kind) {
    case "heading":
      return t("core.slot.heading", "Section tools");
    case "title":
      return t("core.slot.title", "Title");
    case "code":
      return t("core.slot.code", "Code block tools");
    case "mermaid":
      return t("core.slot.mermaid", "Diagram tools");
    case "table":
      return t("core.slot.table", "Table tools");
    case "media":
      return t("core.slot.media", "Media tools");
    default:
      return undefined;
  }
}

function LanguageMenu({
  id,
  editor,
  tooltip,
}: {
  id: "code.language" | "mermaid.language";
  editor: Editor;
  tooltip: string;
}) {
  const view = useActionView(id, editor);
  const menu = useMenuFocus(editor);
  const action = editorActions.get(id);
  if (!view || !action) return null;
  const label = view.value ?? "Plain text";
  const readOnly =
    view.enabled !== true && view.enabled.reason === READ_ONLY_REASON;
  const current = CODE_LANGUAGES.find((option) => option.label === label);
  return (
    <ToolbarMenu
      label={label}
      // The visible value may truncate; the tooltip keeps it whole.
      tooltip={t("core.slot.langValue", "{name}: {value}", {
        name: tooltip,
        value: label,
      })}
      triggerClassName="min-w-0 shrink max-w-[7.5rem]"
      readOnly={readOnly}
      open={menu.open}
      onOpenChange={menu.onOpenChange}
      finalFocus={menu.finalFocus}
      contentLabel={tooltip}
    >
      <LanguageMenuItems
        action={action}
        editor={editor}
        value={current?.value ?? ""}
        onPicked={menu.markPicked}
      />
    </ToolbarMenu>
  );
}

function ItemsMenu({
  label,
  ids,
  editor,
  icon: Icon,
}: {
  label: string;
  ids: readonly string[];
  editor: Editor;
  icon: IconComponent;
}) {
  const view = useActionView(ids[0], editor);
  const menu = useMenuFocus(editor);
  if (!view) return null;
  const readOnly =
    view.enabled !== true && view.enabled.reason === READ_ONLY_REASON;
  return (
    <ToolbarMenu
      label={label}
      tooltip={label}
      readOnly={readOnly}
      icon={<Icon aria-hidden="true" />}
      showLabel={false}
      open={menu.open}
      onOpenChange={menu.onOpenChange}
      finalFocus={menu.finalFocus}
      contentLabel={label}
    >
      <ActionMenuItems ids={ids} editor={editor} onPicked={menu.markPicked} />
    </ToolbarMenu>
  );
}

function SlotContents({
  kind,
  headingId,
  editor,
}: {
  kind: ContextKind;
  headingId: string | null;
  editor: Editor;
}) {
  switch (kind) {
    case "heading":
      // The held heading id travels as the argument: a move never lands on
      // another section when a collaborator deleted this one.
      return (
        <>
          <ActionButton id="section.fold" editor={editor} arg={headingId} />
          <ActionButton id="section.moveUp" editor={editor} arg={headingId} />
          <ActionButton id="section.moveDown" editor={editor} arg={headingId} />
        </>
      );
    case "title":
      return (
        <span className="flex items-center gap-1 px-2 text-xs text-muted-foreground">
          <LockIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{reasonText("Title is always H1.")}</span>
        </span>
      );
    case "code":
      return (
        <>
          <LanguageMenu
            id="code.language"
            editor={editor}
            tooltip={t("core.slot.codeLanguage", "Code language")}
          />
          <ActionButton id="code.copy" editor={editor} />
        </>
      );
    case "mermaid":
      return (
        <>
          <LanguageMenu
            id="mermaid.language"
            editor={editor}
            tooltip={t("core.slot.diagramLanguage", "Diagram language")}
          />
          <ActionButton id="mermaid.copySource" editor={editor} />
        </>
      );
    case "table":
      return (
        <>
          <ItemsMenu
            label={t("core.slot.row", "Row")}
            icon={Rows3Icon}
            editor={editor}
            ids={["table.addRowBefore", "table.addRowAfter", "table.deleteRow"]}
          />
          <ItemsMenu
            label={t("core.slot.column", "Column")}
            icon={Columns3Icon}
            editor={editor}
            ids={[
              "table.addColumnBefore",
              "table.addColumnAfter",
              "table.deleteColumn",
            ]}
          />
          <ActionButton id="table.toggleHeaderRow" editor={editor} />
          <ActionButton id="table.mergeOrSplit" editor={editor} />
        </>
      );
    case "media":
      return <ActionButton id="media.options" editor={editor} />;
    default:
      return null;
  }
}

/**
 * The context slot (spec §4.2): a fixed-width group before Insert whose
 * contents follow the selection's kind, immediately on selection changes.
 * `role="group"` with a changing `aria-label` and no live region; empty for
 * paragraphs and lists, and then hidden from assistive tech. Contents are
 * frozen while focus is in the toolbar (`hold()`); enabled states keep
 * updating, and every run rechecks the live document. The slot never
 * clips (no `overflow-hidden`): each control's 2px focus outline sits 2px
 * outside it (WCAG 2.4.7, 2.4.11); a long language value shrinks instead.
 */
export function ContextSlot({ editor: provided }: { editor?: Editor | null }) {
  const editor = useSurfaceEditor(provided);
  const ref = useRef<HTMLDivElement>(null);
  const { kind, headingId } = useSlotTarget(editor);
  useToolbarHold(editor, ref);
  const label = slotLabel(kind);
  const style = { width: SLOT_WIDTH, minWidth: SLOT_WIDTH };
  if (!editor || !label) {
    return (
      <div
        ref={ref}
        data-slot="context-slot"
        data-kind={kind}
        aria-hidden="true"
        style={style}
      />
    );
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a toolbar group, not a fieldset
    <div
      ref={ref}
      role="group"
      aria-label={label}
      data-slot="context-slot"
      data-kind={kind}
      className="flex items-center gap-0.5 py-1"
      style={style}
    >
      <SlotContents kind={kind} headingId={headingId} editor={editor} />
    </div>
  );
}
