/**
 * Whether a comments entry is safe to render (P4.10): the fields the UI
 * reads have the types it expects, and the author colour is a hex colour
 * (it goes in a `style`). Dependency-free, so the lazy comments chunk can
 * use it without the validator's Yjs and identity imports (which would
 * split the editor chunk, contract A16). The server's validator (P4.2f-2)
 * is stricter; this only keeps one malformed value from a peer or an
 * import from breaking the comments UI.
 */
import { parseKey } from "@/lib/comments/model";

type Rec = Record<string, unknown>;

const isRecord = (value: unknown): value is Rec =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isTime = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value);
const isText = (value: unknown, max: number) =>
  typeof value === "string" && value.length <= max;
const HEX = /^#[0-9a-fA-F]{6}$/;

const isAuthor = (value: unknown) =>
  isRecord(value) &&
  isText(value.id, 64) &&
  isText(value.n, 80) &&
  typeof value.k === "string" &&
  HEX.test(value.k);

const isBytes = (value: unknown) => value instanceof Uint8Array;

export function isRenderableEntry(key: string, value: unknown): boolean {
  const parsed = parseKey(key);
  if (!parsed || !isRecord(value)) return false;
  switch (parsed.kind) {
    case "t":
      return (
        typeof value.v === "number" &&
        isText(value.q, 400) &&
        isTime(value.c) &&
        isAuthor(value.au)
      );
    case "a":
      return (
        isBytes(value.s) &&
        isBytes(value.e) &&
        (value.ps === undefined || isBytes(value.ps)) &&
        (value.pe === undefined || isBytes(value.pe))
      );
    case "s":
      return (
        typeof value.r === "boolean" && isTime(value.at) && isAuthor(value.by)
      );
    case "m":
      return (
        isAuthor(value.au) &&
        isTime(value.c) &&
        (value.del === true
          ? true
          : isText(value.b, 4_000) &&
            (value.ed === undefined || isTime(value.ed)))
      );
  }
}
