/**
 * Joining into My documents (W10, web library §8.1): the join fragment is
 * `id=<share id>` plus the S1b secret, read by the shared link grammar.
 */
import { describe, expect, test } from "bun:test";

import {
  formatJoinFragment,
  isJoinPath,
  libraryJoinUrl,
  readJoinFragment,
} from "@/lib/sharing/library-join";

const SHARE_ID = "7f3a1c2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f";
const E = "AAECAwQFBgcICQoLDA0ODw";
const V = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

describe("library join fragment", () => {
  test("round-trips an edit link and a view link", () => {
    for (const link of [
      { shareId: SHARE_ID, role: "edit" as const, secret: E },
      { shareId: SHARE_ID, role: "view" as const, secret: V },
    ]) {
      const hash = `#${formatJoinFragment(link)}`;
      expect(readJoinFragment(hash)).toEqual({ kind: "join", link });
    }
    expect(
      formatJoinFragment({ shareId: SHARE_ID, role: "edit", secret: E }),
    ).toBe(`id=${SHARE_ID}&e=${E}`);
  });

  test("refuses a missing, repeated or malformed share id", () => {
    for (const hash of [
      `#e=${E}`,
      `#id=nope&e=${E}`,
      `#id=${SHARE_ID}&id=${SHARE_ID}&e=${E}`,
      `#id=${SHARE_ID.toUpperCase()}&e=${E}`,
    ])
      expect(readJoinFragment(hash)).toEqual({ kind: "incomplete" });
  });

  test("keeps the link grammar's answers for the secret", () => {
    expect(readJoinFragment("")).toEqual({ kind: "missing" });
    expect(readJoinFragment(`#id=${SHARE_ID}&e=short`)).toEqual({
      kind: "incomplete",
    });
    expect(readJoinFragment(`#id=${SHARE_ID}&k=1&e=${E}`)).toEqual({
      kind: "newer",
    });
    expect(readJoinFragment(null)).toEqual({ kind: "missing" });
  });

  test("the join URL is /library/join on the library's origin", () => {
    const link = { shareId: SHARE_ID, role: "edit" as const, secret: E };
    expect(libraryJoinUrl(link, "https://tiny.docs.plus")).toBe(
      `https://tiny.docs.plus/library/join#id=${SHARE_ID}&e=${E}`,
    );
    expect(isJoinPath("/library/join")).toBe(true);
    expect(isJoinPath("/join")).toBe(true);
    expect(isJoinPath("/library")).toBe(false);
  });
});
