/**
 * The web library's layout bands on phones and tablets (phones and tablets
 * design §4.1–§4.3, PR M21). Pure: the root's attributes come in as
 * arguments, so the rule is unit-tested without a DOM.
 *
 * - **Phone** (below 768 px, the phone bar's boundary): one thing at a
 *   time. The home is a list, the sidebar is a drawer, a document has a
 *   back button, and menus, Quick Open and Move to… are sheets.
 * - **Docking** (any width): the files sidebar docks only when the window
 *   fits the sidebar plus the page card (§4.3), computed from the page
 *   preferences and never measured, so nothing jumps while a document
 *   loads. Below that it is the overlay drawer.
 */
import {
  CARD_PADDING_REM,
  CLASSIC_CARD_PX,
  cardWidthFor,
  DEFAULT_PAGE_WIDTH,
  DEFAULT_TEXT_SIZE,
  FULL_TEXT_MEASURE,
  type PageGeometry,
  type PageWidth,
} from "@/lib/prefs/page-metrics";

/** Below this width the library uses the phone layout (the phone bar's 768). */
export const PHONE_MAX_PX = 767;
/** The media query for the phone band. */
export const PHONE_QUERY = `(max-width: ${PHONE_MAX_PX}px)`;
/**
 * The docked sidebar's width (`.lw-side`). The design says 240 px; the
 * built sidebar is 260 px, and the rule uses the real one so a docked
 * sidebar never squeezes the card.
 */
export const SIDEBAR_PX = 260;

const WIDTHS: readonly PageWidth[] = ["narrow", "standard", "wide", "full"];

/** The page attributes on `<html>` the rule reads (`lib/prefs/boot-script`). */
export interface PageAttributes {
  /** `data-page-style`: `classic` keeps the previous look's 648 px card. */
  readonly style?: string | null;
  /** `data-text-size`, in px; absent is the Default style's 16. */
  readonly textSize?: string | null;
  /** `data-page-width`; absent is Standard. */
  readonly width?: string | null;
}

/** The card geometry the attributes describe (`null`: classic). */
export function geometryFrom(attributes: PageAttributes): PageGeometry {
  if (attributes.style === "classic") return null;
  const size = Number(attributes.textSize);
  const width = WIDTHS.find((value) => value === attributes.width);
  return {
    size: Number.isFinite(size) && size > 0 ? size : DEFAULT_TEXT_SIZE,
    width: width ?? DEFAULT_PAGE_WIDTH,
  };
}

/**
 * The narrowest window that docks the sidebar: the sidebar plus the page
 * card. Full fills any main area, so its text measure (46 em) stands in
 * for the card: a Full page still gets a readable line beside the sidebar.
 */
export function sidebarDockMinPx(geometry: PageGeometry, rootPx = 16): number {
  const card =
    cardWidthFor(geometry, rootPx) ??
    (geometry
      ? (FULL_TEXT_MEASURE * geometry.size * rootPx) / 16 +
        CARD_PADDING_REM * rootPx
      : CLASSIC_CARD_PX);
  return SIDEBAR_PX + card;
}

/** The layout for a window `width` px wide. */
export interface LibraryLayout {
  /** Below 768 px: list-first home, drawer, back button, sheets. */
  readonly phone: boolean;
  /** The sidebar sits beside the main area (else it is a drawer). */
  readonly docked: boolean;
}

export function libraryLayout(
  width: number,
  attributes: PageAttributes,
  rootPx = 16,
): LibraryLayout {
  const phone = width <= PHONE_MAX_PX;
  return {
    phone,
    docked:
      !phone && width >= sidebarDockMinPx(geometryFrom(attributes), rootPx),
  };
}
