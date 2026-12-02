/**
 * The server's comments validator (comments design §7.3,
 * `lib/comments/validate.ts`) as the agreement tests use it: why the
 * server must reject `update`, or `null`, applying it when accepted.
 * The reason reads `comments_full: <cap>` for a cap, else the
 * `schema_rejected` reason.
 */
import * as Y from "yjs";

import { checkCommentUpdate as validate } from "@/lib/comments/validate";

export function checkCommentUpdate(
  update: Uint8Array,
  server: Y.Doc,
  now: number,
): string | null {
  const verdict = validate(update, server, { now });
  if (!verdict.ok)
    return verdict.code === "comments_full"
      ? `comments_full: ${verdict.reason}`
      : verdict.reason;
  Y.applyUpdate(server, update);
  return null;
}
