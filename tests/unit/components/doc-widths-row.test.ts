import { describe, expect, it } from "bun:test";

import {
  ownWidthLine,
  resetPill,
} from "@/components/settings/panes/doc-widths-row";

/* Settings › Page's line and pill (preferences design §4.6). */
describe("doc widths row copy", () => {
  it("counts documents in the §4.6 words", () => {
    expect(ownWidthLine(1)).toBe("1 document has its own width.");
    expect(ownWidthLine(3)).toBe("3 documents have their own width.");
    expect(resetPill(1)).toBe("1 document now uses your default width.");
    expect(resetPill(3)).toBe("3 documents now use your default width.");
  });
});
