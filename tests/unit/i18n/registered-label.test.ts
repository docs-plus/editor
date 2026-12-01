/** `registeredLabel` reads an action's label through the registry boundary. */
import { afterEach, describe, expect, it } from "bun:test";

import { registeredLabel } from "@/lib/editor-actions/registered-label";
import { addMessages, setUiLocale } from "@/lib/i18n/t-core";

afterEach(() => setUiLocale("en"));

describe("registeredLabel", () => {
  it("is the registry's English, else empty for an unknown id", () => {
    expect(registeredLabel("history.undo")).toBe("Undo");
    expect(registeredLabel("no.such.action")).toBe("");
  });

  it("is the translation when a catalog has one", () => {
    setUiLocale("fa");
    addMessages({ "action.history.undo.label": "واگرد" });
    expect(registeredLabel("history.undo")).toBe("واگرد");
  });
});
