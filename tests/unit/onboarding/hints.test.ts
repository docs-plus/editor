/** OB2: one-time hints (onboarding design §2.1). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { getNotice } from "@/lib/announce";
import {
  HINT_COPY,
  HINTS_CHOICE,
  holdHints,
  resetHintsForTests,
  seenHints,
  showHintOnce,
} from "@/lib/hints";
import { readChoice } from "@/lib/remembered-choice";

beforeEach(() => {
  localStorage.clear();
  resetHintsForTests();
  document.body.replaceChildren();
});
afterEach(() => resetHintsForTests());

describe("showHintOnce", () => {
  test("shows a hint once, ever, and remembers it in tinydocy-ui", () => {
    expect(showHintOnce("save-key", HINT_COPY["save-key"].desktop)).toBe(true);
    expect(getNotice()?.text).toBe("TinyDocy saves as you type.");
    expect(seenHints()).toEqual(["save-key"]);
    expect(localStorage.getItem("tinydocy-ui")).toContain("save-key");
    resetHintsForTests();
    // A new page (the limits reset) still never shows it again.
    expect(showHintOnce("save-key", "again")).toBe(false);
  });

  test("at most one hint per window per 10 minutes", () => {
    expect(showHintOnce("save-key", "a")).toBe(true);
    expect(showHintOnce("close-tab", "b")).toBe(false);
    // Not marked seen: its next trigger may show it.
    expect(readChoice(HINTS_CHOICE).last).toEqual(["save-key"]);
  });

  test("never while a dialog or menu is open, nor during a hold", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    expect(showHintOnce("save-key", "a")).toBe(false);
    dialog.remove();
    holdHints(60_000);
    expect(showHintOnce("save-key", "a")).toBe(false);
    resetHintsForTests();
    expect(showHintOnce("save-key", "a")).toBe(true);
  });

  test("unknown stored ids are dropped, the known ones kept", () => {
    localStorage.setItem(
      "tinydocy-ui",
      JSON.stringify({ v: 1, slots: { hints: { last: ["save-key", "x"] } } }),
    );
    expect(seenHints()).toEqual(["save-key"]);
    expect(showHintOnce("save-key", "a")).toBe(false);
    expect(showHintOnce("close-tab", "b")).toBe(true);
    expect(seenHints()).toEqual(["save-key", "close-tab"]);
  });

  test("a slot that isn't a list of short strings reads as empty", () => {
    localStorage.setItem(
      "tinydocy-ui",
      JSON.stringify({ v: 1, slots: { hints: { last: "save-key" } } }),
    );
    expect(seenHints()).toEqual([]);
  });

  test("the copy of §2.1", () => {
    expect(HINT_COPY["close-tab"]).toBe(
      "Closing a tab doesn't delete anything. Find your documents in the sidebar.",
    );
    expect(HINT_COPY["template-vars"]).toBe(
      "Tip: type {{date}} in a template to fill in the date each time you use it.",
    );
    expect(HINT_COPY["save-key"].library).toBe(
      "Your documents save in this browser as you type.",
    );
  });
});
