/**
 * P2.9b: Restore This Version's pill (UX §5.5) and its wait for the
 * document's own editor.
 */
import { describe, expect, it } from "bun:test";

import {
  restoredMessage,
  waitForEditor,
} from "@/components/desktop/restore-version";

const today = new Date();
const iso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

describe("Restore This Version", () => {
  it("names the document and the day", () => {
    expect(restoredMessage("Q4 plan", iso(today))).toBe(
      "Restored “Q4 plan” to how it was today.",
    );
    const yesterday = new Date(today.getTime() - 86_400_000);
    expect(restoredMessage("", iso(yesterday))).toBe(
      "Restored “Untitled” to how it was yesterday.",
    );
    expect(restoredMessage("Q4 plan", "2020-03-12")).toMatch(
      /^Restored “Q4 plan” to how it was on .*12.*\.$/,
    );
  });

  it("gives up waiting when no editor appears", async () => {
    expect(await waitForEditor(() => true, 30)).toBeNull();
  });
});
