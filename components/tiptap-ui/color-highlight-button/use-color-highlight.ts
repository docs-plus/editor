"use client";

import type { Editor } from "@tiptap/react";
import { useCallback } from "react";
import { useHotkeys } from "react-hotkeys-hook";

import { activeHighlightToken } from "@/extensions/token-highlight";
import { useIsBreakpoint } from "@/hooks/use-is-breakpoint";
// --- Hooks ---
import { useTiptapEditor } from "@/hooks/use-tiptap-editor";
// --- Lib ---
import { isMarkInSchema, isNodeTypeSelected } from "@/lib/editor-utils";
import { highlightTokenFromValue } from "@/lib/highlight-tokens";
// --- Icons ---
import { t } from "@/lib/i18n/t-core";
import { HighlighterIcon } from "@/lib/icons";

export const COLOR_HIGHLIGHT_SHORTCUT_KEY = "mod+shift+h";
/** Labels are getters, read at render in the interface language. */
export const HIGHLIGHT_COLORS = [
  {
    get label() {
      return t("colour.hl.default", "Default background");
    },
    get swatch() {
      return t("colour.hl.defaultSwatch", "Default highlight");
    },
    value: "var(--background)",
    colorValue: "#ffffff",
    border: "var(--border)",
  },
  {
    get label() {
      return t("colour.hl.gray", "Gray background");
    },
    get swatch() {
      return t("colour.hl.graySwatch", "Gray highlight");
    },
    value: "var(--tt-color-highlight-gray)",
    colorValue: "#f8f8f7",
    border: "var(--tt-color-highlight-gray-contrast)",
  },
  {
    get label() {
      return t("colour.hl.brown", "Brown background");
    },
    get swatch() {
      return t("colour.hl.brownSwatch", "Brown highlight");
    },
    value: "var(--tt-color-highlight-brown)",
    colorValue: "#f4eeee",
    border: "var(--tt-color-highlight-brown-contrast)",
  },
  {
    get label() {
      return t("colour.hl.orange", "Orange background");
    },
    get swatch() {
      return t("colour.hl.orangeSwatch", "Orange highlight");
    },
    value: "var(--tt-color-highlight-orange)",
    colorValue: "#fbecdd",
    border: "var(--tt-color-highlight-orange-contrast)",
  },
  {
    get label() {
      return t("colour.hl.yellow", "Yellow background");
    },
    get swatch() {
      return t("colour.hl.yellowSwatch", "Yellow highlight");
    },
    value: "var(--tt-color-highlight-yellow)",
    colorValue: "#fef9c3",
    border: "var(--tt-color-highlight-yellow-contrast)",
  },
  {
    get label() {
      return t("colour.hl.green", "Green background");
    },
    get swatch() {
      return t("colour.hl.greenSwatch", "Green highlight");
    },
    value: "var(--tt-color-highlight-green)",
    colorValue: "#dcfce7",
    border: "var(--tt-color-highlight-green-contrast)",
  },
  {
    get label() {
      return t("colour.hl.blue", "Blue background");
    },
    get swatch() {
      return t("colour.hl.blueSwatch", "Blue highlight");
    },
    value: "var(--tt-color-highlight-blue)",
    colorValue: "#e0f2fe",
    border: "var(--tt-color-highlight-blue-contrast)",
  },
  {
    get label() {
      return t("colour.hl.purple", "Purple background");
    },
    get swatch() {
      return t("colour.hl.purpleSwatch", "Purple highlight");
    },
    value: "var(--tt-color-highlight-purple)",
    colorValue: "#f3e8ff",
    border: "var(--tt-color-highlight-purple-contrast)",
  },
  {
    get label() {
      return t("colour.hl.pink", "Pink background");
    },
    get swatch() {
      return t("colour.hl.pinkSwatch", "Pink highlight");
    },
    value: "var(--tt-color-highlight-pink)",
    colorValue: "#fcf1f6",
    border: "var(--tt-color-highlight-pink-contrast)",
  },
  {
    get label() {
      return t("colour.hl.red", "Red background");
    },
    get swatch() {
      return t("colour.hl.redSwatch", "Red highlight");
    },
    value: "var(--tt-color-highlight-red)",
    colorValue: "#ffe4e6",
    border: "var(--tt-color-highlight-red-contrast)",
  },
];
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

export type HighlightMode = "mark" | "node";

/**
 * Configuration for the color highlight functionality
 */
export interface UseColorHighlightConfig {
  /**
   * The Tiptap editor instance.
   */
  editor?: Editor | null;
  /**
   * The color to apply when toggling the highlight.
   */
  highlightColor?: string;
  /**
   * Optional label to display alongside the icon.
   */
  label?: string;
  /**
   * Whether the button should hide when the mark is not available.
   * @default false
   */
  hideWhenUnavailable?: boolean;
  /**
   * The highlighting mode to use.
   * - "mark": Uses the highlight mark extension (default)
   * - "node": Uses the node background extension
   * @default "mark"
   */
  mode?: HighlightMode;
  /**
   * When true, uses the actual color value (colorValue) instead of CSS variable (value).
   * @default false
   */
  useColorValue?: boolean;
  /**
   * Called when the highlight is applied.
   */
  onApplied?: ({
    color,
    label,
    mode,
  }: {
    color: string;
    label: string;
    mode: HighlightMode;
  }) => void;
}

export function pickHighlightColorsByValue(values: string[]) {
  const colorMap = new Map(
    HIGHLIGHT_COLORS.map((color) => [color.value, color]),
  );
  return values
    .map((value) => colorMap.get(value))
    .filter((color): color is (typeof HIGHLIGHT_COLORS)[number] => !!color);
}

/**
 * Gets the appropriate color value based on configuration
 */
export function getHighlightColorValue(
  color: string,
  useColorValue: boolean = false,
): string {
  if (!useColorValue) return color;

  const colorItem = HIGHLIGHT_COLORS.find(
    (c) => c.value === color || c.colorValue === color,
  );
  return colorItem?.colorValue || color;
}

/**
 * Checks if highlight can be applied based on the mode and current editor state
 */
export function canColorHighlight(
  editor: Editor | null,
  mode: HighlightMode = "mark",
): boolean {
  if (!editor?.isEditable) return false;

  if (mode === "mark") {
    if (
      !isMarkInSchema("highlight", editor) ||
      isNodeTypeSelected(editor, ["image"])
    )
      return false;

    return editor.can().setMark("highlight");
  } else {
    return false;
  }
}

/**
 * Checks if highlight is currently active
 */
export function isColorHighlightActive(
  editor: Editor | null,
  highlightColor?: string,
  mode: HighlightMode = "mark",
): boolean {
  if (!editor?.isEditable) return false;

  if (mode === "mark") {
    if (!highlightColor) return editor.isActive("highlight");
    // Compare tokens: a legacy `var(--tt-color-highlight-X)` and a bare `X`
    // are the same swatch. A non-token swatch ("Default background") is
    // never pressed.
    const token = highlightTokenFromValue(highlightColor);
    return token !== null && activeHighlightToken(editor.state) === token;
  } else {
    if (!highlightColor) return false;

    try {
      const { state } = editor;
      const { selection } = state;

      const $pos = selection.$anchor;
      for (let depth = $pos.depth; depth >= 0; depth--) {
        const node = $pos.node(depth);
        if (node && node.attrs?.backgroundColor === highlightColor) {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }
}

/**
 * Removes highlight based on the mode
 */
export function removeHighlight(
  editor: Editor | null,
  mode: HighlightMode = "mark",
): boolean {
  if (!editor?.isEditable) return false;
  if (!canColorHighlight(editor, mode)) return false;

  if (mode === "mark") {
    return editor.chain().focus().unsetMark("highlight").run();
  }

  return false;
}

/**
 * Determines if the highlight button should be shown
 */
export function shouldShowColorHighlightButton(props: {
  editor: Editor | null;
  hideWhenUnavailable: boolean;
  mode: HighlightMode;
}): boolean {
  const { editor, hideWhenUnavailable, mode } = props;

  if (!editor?.isEditable) return false;

  if (!hideWhenUnavailable) {
    return true;
  }

  // hideWhenUnavailable=true: check schema/extension availability
  if (mode === "mark") {
    if (!isMarkInSchema("highlight", editor)) return false;
  } else {
    return false;
  }

  if (!editor.isActive("inlineCode")) {
    return canColorHighlight(editor, mode);
  }

  return true;
}

export function useColorHighlight(config: UseColorHighlightConfig) {
  const {
    editor: providedEditor,
    label,
    highlightColor,
    hideWhenUnavailable = false,
    mode = "mark",
    useColorValue = false,
    onApplied,
  } = config;

  const { editor } = useTiptapEditor(providedEditor);
  const isMobile = useIsBreakpoint();
  const canColorHighlightState = canColorHighlight(editor, mode);
  const actualColor = highlightColor
    ? getHighlightColorValue(highlightColor, useColorValue)
    : highlightColor;
  const isActive = isColorHighlightActive(editor, actualColor, mode);

  const isVisible =
    !editor ||
    shouldShowColorHighlightButton({ editor, hideWhenUnavailable, mode });

  const handleColorHighlight = useCallback(() => {
    if (!editor || !canColorHighlightState || !actualColor || !label)
      return false;

    if (mode === "mark") {
      if (editor.state.storedMarks) {
        const highlightMarkType = editor.schema.marks.highlight;
        if (highlightMarkType) {
          editor.view.dispatch(
            editor.state.tr.removeStoredMark(highlightMarkType),
          );
        }
      }

      setTimeout(() => {
        const success = editor
          .chain()
          .focus()
          .toggleHighlight({ color: actualColor })
          .run();
        if (success) {
          onApplied?.({ color: actualColor, label, mode });
        }
        return success;
      }, 0);

      return true;
    } else {
      return false;
    }
  }, [canColorHighlightState, actualColor, editor, label, onApplied, mode]);

  const handleRemoveHighlight = useCallback(() => {
    const success = removeHighlight(editor, mode);
    if (success) {
      onApplied?.({
        color: "",
        label: t("colour.hl.remove", "Remove highlight"),
        mode,
      });
    }
    return success;
  }, [editor, onApplied, mode]);

  useHotkeys(
    COLOR_HIGHLIGHT_SHORTCUT_KEY,
    (event) => {
      event.preventDefault();
      handleColorHighlight();
    },
    {
      enabled: isVisible && canColorHighlightState,
      enableOnContentEditable: !isMobile,
      enableOnFormTags: true,
    },
  );

  return {
    isVisible,
    isActive,
    handleColorHighlight,
    handleRemoveHighlight,
    canColorHighlight: canColorHighlightState,
    label: label || t("colour.hl.label", "Highlight"),
    shortcutKeys: COLOR_HIGHLIGHT_SHORTCUT_KEY,
    Icon: HighlighterIcon,
    mode,
  };
}
