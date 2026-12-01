"use client";

import type { Editor } from "@tiptap/react";

import { canToggleList } from "@/components/tiptap-ui/list-button";
import type { ListOption } from "@/components/tiptap-ui/list-dropdown-menu/use-list-dropdown-menu";
import {
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { t } from "@/lib/i18n/t-core";

/**
 * `ListDropdownMenu`'s popup: "No list", then each list type, the current
 * one checked. It loads with the smart toolbar's menu chunk
 * (`components/smart-toolbar/menu-bodies.ts`), so the editor chunk keeps
 * only the trigger.
 */
export function ListMenuContent({
  editor,
  lists,
  value,
  onValueChange,
  finalFocus,
}: {
  editor: Editor | null;
  lists: ListOption[];
  value: string;
  onValueChange: (value: string) => void;
  finalFocus: () => HTMLElement | boolean;
}) {
  return (
    // As wide as its longest label, not the trigger: "Numbered list" wraps
    // at the trigger's width.
    <DropdownMenuContent
      align="start"
      finalFocus={finalFocus}
      className="w-auto"
    >
      <DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>
        <DropdownMenuRadioItem value="none" closeOnClick>
          {t("menus.list.none", "No list")}
        </DropdownMenuRadioItem>
        {lists.map((option) => (
          <DropdownMenuRadioItem
            key={option.type}
            value={option.type}
            closeOnClick
            disabled={!canToggleList(editor, option.type)}
          >
            {option.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  );
}
