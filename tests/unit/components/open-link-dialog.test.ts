/**
 * File › Open Link… (P4.5): what the dialog does with main's answer. Main
 * already explained a refusal in a native dialog, so a bad paste keeps the
 * dialog open to fix; Cancel and failures close it; a join opens the doc.
 */
import { describe, expect, it } from "bun:test";

import { joinOutcome } from "@/components/desktop/share/open-link-dialog";

const fail = (code: string) =>
  ({ ok: false, error: { code, message: "" } }) as never;

describe("joinOutcome", () => {
  it("a join opens its document", () => {
    expect(joinOutcome({ ok: true, value: { docId: "d" } } as never)).toEqual({
      open: "d",
    });
  });

  it("a refused link stays open to fix; too many asks says so", () => {
    expect(joinOutcome(fail("invalid_argument"))).toEqual({ stay: null });
    expect(joinOutcome(fail("rate_limited"))).toEqual({
      stay: "Too many links at once. Try again in a moment.",
    });
  });

  it("Cancel and failures main explained close it", () => {
    for (const code of ["cancelled", "offline", "not_found", "shares_off"])
      expect(joinOutcome(fail(code))).toEqual({ close: true });
  });
});
