import type { CSSProperties } from "react";

import { t } from "@/lib/i18n/t-core";
import {
  type HighlightToken,
  TEXT_COLOR_PALETTE,
  type TextColorToken,
} from "@/lib/text-style-tokens";

/** One colour choice; a null token is "Default text" / "No highlight". */
export type Swatch =
  | { kind: "text"; token: TextColorToken | null }
  | { kind: "highlight"; token: HighlightToken | null };

/** A colour token's name ("Teal"), in the interface language. */
export function colourName(token: HighlightToken): string {
  switch (token) {
    case "gray":
      return t("core.colour.gray", "Gray");
    case "brown":
      return t("core.colour.brown", "Brown");
    case "red":
      return t("core.colour.red", "Red");
    case "orange":
      return t("core.colour.orange", "Orange");
    case "yellow":
      return t("core.colour.yellow", "Yellow");
    case "green":
      return t("core.colour.green", "Green");
    case "teal":
      return t("core.colour.teal", "Teal");
    case "blue":
      return t("core.colour.blue", "Blue");
    case "purple":
      return t("core.colour.purple", "Purple");
    default:
      return t("core.colour.pink", "Pink");
  }
}

export function swatchName(swatch: Swatch): string {
  if (swatch.kind === "text") {
    return swatch.token
      ? t("core.colour.text", "{colour} text", {
          colour: colourName(swatch.token),
        })
      : t("core.colour.defaultText", "Default text");
  }
  return swatch.token
    ? t("core.colour.highlight", "{colour} highlight", {
        colour: colourName(swatch.token),
      })
    : t("core.colour.none", "No highlight");
}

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
