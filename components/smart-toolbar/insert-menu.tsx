"use client";

import { useCurrentEditor } from "@tiptap/react";
import { useCallback, useEffect, useRef, useState } from "react";

import { ActionButton } from "@/components/smart-toolbar/action-button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu-trigger";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { editorActions } from "@/lib/editor-actions";
import { onUiIntent } from "@/lib/editor-actions/ui-intents";
import { templateMermaidAction } from "@/lib/editor-actions/v11-actions";
import { actionLabel } from "@/lib/i18n/registry-labels";
import { t } from "@/lib/i18n/t-core";
import { ChevronDownIcon, PlusIcon } from "@/lib/icons";
import {
  INSERT_KIND_CHOICE,
  type InsertKind,
  TABLE_SIZE_CHOICE,
  useRememberedChoice,
} from "@/lib/remembered-choice";
import { cn } from "@/lib/utils";

import type { InsertStepKind as Step } from "./insert/insert-step";
import { menuBody, useMenuGate } from "./lazy-menu";
import { lazySurface, loadInsertStep, preloadSurfaces } from "./lazy-surface";
import type { SurfaceProps } from "./types";
import "./smart-toolbar.scss";

/**
 * The table grid and the embed form (owner decision O1): their own chunk,
 * fetched when the Insert button gets hover or focus, or when a step is
 * asked for, and rendered only once a step opens.
 */
const InsertStep = lazySurface(
  () => loadInsertStep().then((module) => module.InsertStep),
  undefined,
  ({ step }) =>
    step === "table"
      ? t("core.load.tablePicker", "the table picker")
      : t("core.load.embedForm", "the embed form"),
);

/** The menu's popup and items are in the menu chunk (`insert-menu-body.tsx`). */
const InsertMenuContent = menuBody((bodies) => bodies.InsertMenuContent);

const stepLabel = (step: Step) =>
  step === "table"
    ? t("core.insert.table", "Insert table")
    : t("core.insert.embedMedia", "Embed media");

/** The M10 face's name ("Insert quote"); its visible text is the label. */
function faceLabel(id: string): string {
  switch (id) {
    case "insert.image":
      return t("core.insert.image", "Insert image");
    case "insert.embed":
      return t("core.insert.embed", "Insert embed");
    case "insert.table":
      return t("core.insert.table", "Insert table");
    case "insert.quote":
      return t("core.insert.quote", "Insert quote");
    case "insert.codeBlock":
      return t("core.insert.codeBlock", "Insert code block");
    case "insert.mermaid":
      // The registry's own name for inserting the last used template.
      return actionLabel(templateMermaidAction);
    default:
      return t("core.insert.divider", "Insert divider");
  }
}

/**
 * M10: the face's registry id, or null with nothing remembered (the face
 * then stays "+ Insert" and opens the menu, D2 Decision 1).
 */
const faceActionId = (kind: InsertKind | null) =>
  kind && editorActions.get(`insert.${kind}`) ? `insert.${kind}` : null;

/**
 * `+ Insert ▾` (spec §4.1): lists every registry action in group `insert`
 * (E's templates join that way). Kinds that need input first (table size,
 * embed link) answer the action's `insert.open` intent with their step
 * (M10), anchored to the Insert button. The table grid opens at the last
 * size (M17a); the last inserted kind is pre-highlighted. At T1 the last
 * kind also gets a labelled face beside the menu (M10). PR D2 owns.
 */
export function InsertMenu({ editor: providedEditor }: SurfaceProps) {
  const { editor: contextEditor } = useCurrentEditor();
  const editor = providedEditor ?? contextEditor ?? null;
  const tableSize = useRememberedChoice(TABLE_SIZE_CHOICE);
  const lastKind = useRememberedChoice(INSERT_KIND_CHOICE);
  const faceId = faceActionId(lastKind.ready ? lastKind.last : null);
  // The step stays rendered until the popover has finished closing: a
  // focused cell removed from a still-open popover makes Base UI pull focus
  // back into the popup, away from the editor a pick just focused.
  const [menuOpen, setMenuOpen] = useState(false);
  const openMenu = useMenuGate(setMenuOpen);
  const [step, setStep] = useState<Step | null>(null);
  const [stepOpen, setStepOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const stepPopupRef = useRef<HTMLDivElement>(null);

  /**
   * Base UI returns focus when the step unmounts, after its exit animation,
   * and moves it unconditionally for any `finalFocus` given. Back to the
   * trigger only while focus is still lost in the closing step (Esc): a
   * pick has focused the editor, and a click on another control in the
   * meantime has focused that control (or opened its menu, which focus
   * leaving would close).
   */
  const stepFinalFocus = useCallback(() => {
    const active = document.activeElement;
    const lost =
      !active ||
      active === document.body ||
      !active.isConnected ||
      Boolean(stepPopupRef.current?.contains(active));
    return lost ? (triggerRef.current ?? true) : false;
  }, []);

  useEffect(() => {
    if (!editor) return;
    return onUiIntent(editor, (intent) => {
      if (intent.type !== "insert.open") return false;
      if (intent.kind !== "table" && intent.kind !== "embed") return false;
      const kind = intent.kind;
      preloadSurfaces();
      // Let the menu close and hand focus back first.
      requestAnimationFrame(() => {
        setStep(kind);
        setStepOpen(true);
      });
      return true;
    });
  }, [editor]);

  if (!editor) return null;
  const insert = t("core.insert.insert", "Insert");

  return (
    <>
      {faceId ? (
        // M10 face, T1 only: the tier hides it from T2 on, where the plain
        // menu (with the kind pre-highlighted) remains.
        <span data-collapse-tier="t2" className="contents">
          <ActionButton
            id={faceId}
            editor={editor}
            showLabel
            label={faceLabel(faceId)}
          />
        </span>
      ) : null}
      <DropdownMenu open={menuOpen} onOpenChange={openMenu}>
        <DropdownMenuTrigger
          render={
            <ToolbarButton
              ref={triggerRef}
              type="button"
              size="sm"
              className={cn(
                "st-insert-trigger",
                faceId && "st-insert-trigger--split",
              )}
              aria-label={insert}
              tooltip={insert}
              onMouseDown={(event) => event.preventDefault()}
              onPointerEnter={preloadSurfaces}
              onFocus={preloadSurfaces}
            />
          }
        >
          <PlusIcon className="st-insert-plus" aria-hidden="true" />
          <span className="st-insert-label">{insert}</span>
          <ChevronDownIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <InsertMenuContent editor={editor} />
      </DropdownMenu>

      <Popover
        open={stepOpen}
        onOpenChange={setStepOpen}
        onOpenChangeComplete={(open) => {
          if (!open) setStep(null);
        }}
      >
        {/* No trigger: the step anchors to the Insert button itself, so no
            hidden focusable element joins the toolbar's roving set. */}
        <PopoverContent
          ref={stepPopupRef}
          anchor={triggerRef}
          aria-label={step ? stepLabel(step) : undefined}
          align="start"
          className={step === "embed" ? "w-80" : undefined}
          finalFocus={stepFinalFocus}
        >
          {step ? (
            <InsertStep
              step={step}
              editor={editor}
              tableSize={tableSize.last}
              onDone={() => setStepOpen(false)}
            />
          ) : null}
        </PopoverContent>
      </Popover>
    </>
  );
}
