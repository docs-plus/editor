import type { CSSProperties } from "react";

import { colorLabel } from "@/lib/editor-actions/surface-actions";
import { actionLabel, optionLabel } from "@/lib/i18n/registry-labels";
import { lookup, t } from "@/lib/i18n/t-core";
import {
  type HighlightToken,
  TEXT_COLOR_PALETTE,
  type TextColorToken,
} from "@/lib/text-style-tokens";

/** One colour choice; a null token is "Default text" / "No highlight". */
export type Swatch =
  | { kind: "text"; token: TextColorToken | null }
  | { kind: "highlight"; token: HighlightToken | null };

/**
 * A colour token's name ("Teal"): `core.colour.<token>` when a catalog has
 * it, else the registry's English, so English ships once.
 */
export const colourName = (token: HighlightToken): string =>
  lookup(`core.colour.${token}`) ?? colorLabel(token);

/**
 * A swatch's name ("Teal text", "No highlight"): the colour actions'
 * option labels and the unset action's label, read at the registry
 * boundary, so this file adds no copy of their English.
 */
export function swatchName(swatch: Swatch): string {
  if (swatch.kind === "text") {
    return swatch.token
      ? optionLabel(TEXT_ACTION, {
          value: swatch.token,
          label: `${colorLabel(swatch.token)} text`,
        })
      : t("core.colour.defaultText", "Default text");
  }
  return swatch.token
    ? optionLabel(HIGHLIGHT_ACTION, {
        value: swatch.token,
        label: `${colorLabel(swatch.token)} highlight`,
      })
    : actionLabel({ id: "color.highlight.unset", label: "No highlight" });
}

const TEXT_ACTION = { id: "color.text.apply" };
const HIGHLIGHT_ACTION = { id: "color.highlight.apply" };

/**
 * Inline custom properties read by `smart-toolbar.scss`, so the token
 * palette stays the one source of colour: text swatches carry both theme
 * values, highlights reuse the editor's highlight variables.
 */
export function swatchStyle(swatch: Swatch): CSSProperties | undefined {
  if (!swatch.token) return undefined;
  if (swatch.kind === "highlight") {
    return {
      "--swatch": `var(--tt-color-highlight-${swatch.token})`,
    } as CSSProperties;
  }
  const { light, dark } = TEXT_COLOR_PALETTE[swatch.token];
  return { "--swatch-light": light, "--swatch-dark": dark } as CSSProperties;
}
