/**
 * The server's comments validator (comments design §7.3,
 * `lib/comments/validate.ts`) as the agreement tests use it: why the
 * server must reject `update`, or `null`, applying it when accepted.
 * The reason reads `comments_full: <cap>` for a cap, else the
 * `schema_rejected` reason. `writer` stands for the sender's connection,
 * as the guard sees it (`collected-plants.ts`); without one, every update
 * comes from a fresh connection.
 */
import * as Y from "yjs";

import { checkCommentUpdate as validate } from "@/lib/comments/validate";
import { watchWriters } from "@/lib/security/collected-plants";

const watched = new WeakSet<Y.Doc>();

export function checkCommentUpdate(
  update: Uint8Array,
  server: Y.Doc,
  now: number,
  writer: object | null = null,
): string | null {
  if (!watched.has(server)) {
    watched.add(server);
    watchWriters(server);
  }
  const verdict = validate(update, server, { now, writer });
  if (!verdict.ok)
    return verdict.code === "comments_full"
      ? `comments_full: ${verdict.reason}`
      : verdict.reason;
  Y.applyUpdate(server, update, writer);
  return null;
}
