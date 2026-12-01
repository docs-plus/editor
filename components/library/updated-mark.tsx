/**
 * The Updated marker on a document row (P4.8): a dot, and the word for
 * screen readers, so the row's accessible name says it ("Q4 plan,
 * Updated"). Rows show it when `isUpdated` says so.
 */
import { UPDATED_HINT, UPDATED_LABEL } from "@/lib/library/updated";

export function UpdatedMark() {
  return (
    <span className="lib-updated" title={UPDATED_HINT} data-updated="">
      <span className="lib-updated-dot" aria-hidden="true" />
      <span className="lib-visually-hidden">{`, ${UPDATED_LABEL}`}</span>
    </span>
  );
}
