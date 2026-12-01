/**
 * Reading `library.json` from an import, a restore or a backup folder. The
 * file is untrusted: it is bounded in bytes before it is decoded or
 * parsed, must be UTF-8 JSON, and then goes through the one validator
 * (`validate.ts`). Unknown keys are ignored; a higher `format` is refused
 * as `too_new` before any other check, so a newer file never reads as
 * "damaged".
 */
import {
  LIBRARY_JSON_FORMAT,
  LIBRARY_JSON_LIMITS,
  type LibraryJson,
  LibraryJsonError,
} from "./schema";
import { validateLibraryJson } from "./validate";

export type LibraryJsonRead = {
  library: LibraryJson;
  /** Cosmetic values that read as unset (`validate.ts`). */
  warnings: readonly string[];
};

/** UTF-8 bytes of `text`, without encoding it (a lone surrogate counts 3, as TextEncoder writes U+FFFD). */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < text.length &&
      (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00
    ) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function decode(input: string | Uint8Array): string {
  const max = LIBRARY_JSON_LIMITS.maxBytes;
  // A string's UTF-8 size is at least its length (in UTF-16 units) and at
  // most three times it, so only a string in between needs counting.
  const tooLarge =
    input.length > max ||
    (typeof input === "string" &&
      input.length * 3 > max &&
      utf8Length(input) > max);
  if (tooLarge)
    throw new LibraryJsonError("too_large", `larger than ${max} bytes`);
  if (typeof input === "string") return input;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      input,
    );
  } catch {
    throw new LibraryJsonError("not_json", "not UTF-8 text");
  }
}

/**
 * Parses and validates `library.json`. Throws {@link LibraryJsonError}:
 * `too_large`, `not_json`, `too_new` or `invalid` (with `problems`).
 */
export function readLibraryJson(input: string | Uint8Array): LibraryJsonRead {
  const text = decode(input).replace(/^﻿/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LibraryJsonError("not_json", "not JSON");
  }
  const result = validateLibraryJson(parsed);
  if (result.tooNew !== null)
    throw new LibraryJsonError(
      "too_new",
      `format ${result.tooNew} is newer than ${LIBRARY_JSON_FORMAT}: made with a newer TinyDocy`,
    );
  if (!result.library) {
    const more = result.dropped > 0 ? ` (and ${result.dropped} more)` : "";
    throw new LibraryJsonError(
      "invalid",
      `${result.problems.length + result.dropped} problems${more}`,
      result.problems,
    );
  }
  return { library: result.library, warnings: result.warnings };
}
