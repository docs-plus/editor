/**
 * Stable ids for the showcase seed. Everything derives from the namespace
 * and the content's own keys, so a re-run reaches the same documents,
 * threads and authors instead of making new ones.
 */
import { createHash } from "node:crypto";

import { isNewDocumentId } from "@/lib/platform/document-id";
import { isValidUserDocumentId } from "@/lib/security/doc-id-validator";

/** `--namespace`: lower case, digits and `-`, at most 32 characters. */
const NAMESPACE = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** A showcase slug (`launch-plan`): the same rule, at most 64 characters. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const DEFAULT_NAMESPACE = "showcase";

export const isShowcaseNamespace = (value: string): boolean =>
  NAMESPACE.test(value);

export const isShowcaseSlug = (value: string): boolean => SLUG.test(value);

function digest(...parts: string[]): Buffer {
  // NUL can't occur in a namespace or slug, so the parts can't run together.
  return createHash("sha256")
    .update(["tinydocy-showcase", ...parts].join("\0"))
    .digest();
}

/**
 * The document id for `slug` under `namespace`: a UUID (version 8, RFC
 * 9562's custom form) from SHA-256, so it is a valid sandbox document id
 * and a valid new tab id (`isNewDocumentId`), and never equal to a
 * visitor's random version 4 id.
 */
export function showcaseDocId(namespace: string, slug: string): string {
  if (!isShowcaseNamespace(namespace))
    throw new Error(`invalid namespace ${JSON.stringify(namespace)}`);
  if (!isShowcaseSlug(slug))
    throw new Error(`invalid slug ${JSON.stringify(slug)}`);
  const bytes = digest("doc", namespace, slug).subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  // The app's own rules, checked rather than assumed.
  if (!isValidUserDocumentId(id) || !isNewDocumentId(id))
    throw new Error(`derived id ${id} is not a valid document id`);
  return id;
}

/**
 * A stable 22-character base64url id (the comments model's `Id` form:
 * 128 bits) for comment threads, messages and authors.
 */
export function stableId(...parts: string[]): string {
  return digest("id", ...parts)
    .subarray(0, 16)
    .toString("base64url")
    .slice(0, 22);
}
