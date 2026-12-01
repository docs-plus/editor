/**
 * The root allowlist per document kind (comments design §7.1, P4.2f-1).
 * Each Hocuspocus document may hold only the top-level Yjs types its kind
 * writes; the guard refuses updates that insert into, or delete from, any
 * other root. Stored documents keep stray roots they already hold: only new
 * writes are refused.
 *
 * Pure (no env reads beyond the isolated-tabs switch), so the audit script
 * (`scripts/audit-doc-roots.ts`) reports against the same table.
 */
import { COMMENTS_ROOT } from "@/lib/comments/model";
import {
  isTabsDocumentId,
  PLAYGROUND_DOC,
} from "@/lib/security/doc-id-validator";
import { isShareNamespace } from "@/lib/sharing/share-name";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

export type DocumentKind = "tabs" | "share" | "playground" | "sandbox";

/** `global-tabs*` roots, written by `GlobalTabsIndex`. */
const TABS_ROOTS = ["tabs", "meta"] as const;

/** Allowed top-level type names per kind. */
export const ALLOWED_ROOTS: Readonly<
  Record<DocumentKind, ReadonlySet<string>>
> = {
  tabs: new Set(TABS_ROOTS),
  share: new Set([EDITOR_FRAGMENT_NAME, COMMENTS_ROOT]),
  playground: new Set([EDITOR_FRAGMENT_NAME]),
  sandbox: new Set([EDITOR_FRAGMENT_NAME]),
};

/** The kind of a document by its name; anything unrecognised is a sandbox document. */
export function documentKindOf(
  name: string,
  allowIsolatedTabs?: boolean,
): DocumentKind {
  if (isTabsDocumentId(name, allowIsolatedTabs)) return "tabs";
  if (isShareNamespace(name)) return "share";
  if (name === PLAYGROUND_DOC) return "playground";
  return "sandbox";
}

export function allowedRootsFor(
  name: string,
  allowIsolatedTabs?: boolean,
): ReadonlySet<string> {
  return ALLOWED_ROOTS[documentKindOf(name, allowIsolatedTabs)];
}
