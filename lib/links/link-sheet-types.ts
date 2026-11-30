/**
 * What the link host hands the phone sheet (search-linking §4.5a, Phone):
 * the card's model, its actions, and where focus returns. Types only, so
 * `lib/links` never imports the sheet's React component; a host passes
 * `openLinkSheet` from `components/links/link-sheet.tsx` as `openSheet`.
 */
import type {
  LinkCardAction,
  LinkCardModel,
  LinkDetails,
} from "@/lib/links/link-card";

export interface LinkSheetRequest {
  readonly model: LinkCardModel;
  /** The rows for a model, grouped (`sheetGroups`). */
  actionsFor(model: LinkCardModel): LinkCardAction[][];
  /**
   * Focus on close: the link while reading; null (nowhere) while editing,
   * since focusing the editor on a phone raises the keyboard.
   */
  readonly returnFocus: HTMLElement | null;
  /** Made `inert` while the sheet is open (the page behind it). */
  readonly page: HTMLElement | null;
  /** Details the snapshot lacked (snippet, heading), when the host has them. */
  readonly moreDetails?: Promise<LinkDetails | null>;
}

export type OpenLinkSheet = (request: LinkSheetRequest) => void;
