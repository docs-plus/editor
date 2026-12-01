"use client";

import type { Editor } from "@tiptap/react";

import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { bundleSetLabel } from "@/extensions/repeat-formatting/bundle";
import { runAction } from "@/lib/editor-actions/registry";
import {
  formatsApplyAction,
  formatsSaveAction,
  runWithEngine,
} from "@/lib/editor-actions/v11-actions";
import { actionLabel } from "@/lib/i18n/registry-labels";
import { t } from "@/lib/i18n/t-core";

import { openPalette } from "../palette/palette-store";
import { DescribedItem } from "./described-item";
import { FormatPreview } from "./format-preview";
import { removeFormatWithUndo } from "./remove-format";
import { useEActionReason, useSavedFormats } from "./use-e-action";

/** Focuses the first format to remove once the opening menu settles. */
const focusSoon = (item: HTMLElement | null) => {
  if (item) requestAnimationFrame(() => item.focus());
};

/**
 * Your formats in the text style dropdown (design pass §4), after the
 * styles: each saved format named in its own formatting (its description
 * is the long label, or why it cannot apply), "Save selection as format…"
 * (the palette's save view) and "Remove a format ▸", whose pick removes
 * at once with an Undo pill. A lazy chunk loaded with the dropdown's
 * first open (editor-chunk budget).
 */
export function StyleFormats({
  editor,
  onPicked,
  removing = false,
}: {
  editor: Editor;
  /** Hands focus back to the editor when the menu closes. */
  onPicked: () => void;
  /** Opened for `formats.remove`: "Remove a format ▸" starts open. */
  removing?: boolean;
}) {
  const saved = useSavedFormats();
  const apply = useEActionReason(formatsApplyAction, editor);
  const save = useEActionReason(formatsSaveAction, editor);
  const remove = t("menus.formats.remove", "Remove a format");
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>
          {t("menus.formats.yours", "Your formats")}
        </DropdownMenuLabel>
        {saved.map((format) => (
          <DescribedItem
            key={format.id}
            data-saved-format=""
            label={
              <FormatPreview bundle={format.bundle}>
                {format.name}
              </FormatPreview>
            }
            description={apply ?? bundleSetLabel(format.bundle)}
            disabled={apply !== undefined}
            onClick={() => {
              onPicked();
              runWithEngine(editor, () =>
                runAction(editor, formatsApplyAction, format.id),
              );
            }}
          />
        ))}
        <DescribedItem
          label={actionLabel(formatsSaveAction)}
          description={save}
          disabled={save !== undefined}
          onClick={() => openPalette(editor, "save-format")}
        />
        {saved.length > 0 ? (
          <DropdownMenuSub defaultOpen={removing}>
            <DropdownMenuSubTrigger>{remove}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent aria-label={remove}>
              {saved.map((format, index) => (
                <DropdownMenuItem
                  key={format.id}
                  ref={index === 0 && removing ? focusSoon : undefined}
                  onClick={() => {
                    onPicked();
                    removeFormatWithUndo(format, index);
                  }}
                >
                  <span className="min-w-0 truncate">{format.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
      </DropdownMenuGroup>
    </>
  );
}
