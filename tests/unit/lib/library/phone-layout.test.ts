import { describe, expect, it } from "bun:test";

import {
  geometryFrom,
  libraryLayout,
  SIDEBAR_PX,
  sidebarDockMinPx,
} from "@/lib/library/phone-layout";

describe("library phone layout (phones and tablets §4.1–§4.3)", () => {
  it("is the phone layout below 768 px only", () => {
    expect(libraryLayout(390, {}).phone).toBe(true);
    expect(libraryLayout(767, {}).phone).toBe(true);
    expect(libraryLayout(768, {}).phone).toBe(false);
  });

  it("never docks the sidebar on a phone", () => {
    expect(libraryLayout(767, { width: "narrow", textSize: "14" }).docked).toBe(
      false,
    );
  });

  it("docks at the sidebar plus the Standard card at 16 px", () => {
    // 33 em × 16 px + 6 rem padding = 624 px, plus the 260 px sidebar.
    expect(sidebarDockMinPx(geometryFrom({}))).toBe(SIDEBAR_PX + 624);
    // iPad portrait (820) gets the drawer, iPad landscape (1180) docks.
    expect(libraryLayout(820, {}).docked).toBe(false);
    expect(libraryLayout(1180, {}).docked).toBe(true);
  });

  it("follows the text size and width, computed, never measured", () => {
    const large = sidebarDockMinPx(geometryFrom({ textSize: "24" }));
    expect(large).toBe(SIDEBAR_PX + 33 * 24 + 96);
    const narrow = sidebarDockMinPx(geometryFrom({ width: "narrow" }));
    expect(narrow).toBe(SIDEBAR_PX + 30 * 16 + 96);
    expect(libraryLayout(1024, { textSize: "24" }).docked).toBe(false);
    expect(libraryLayout(1024, {}).docked).toBe(true);
  });

  it("keeps the classic 648 px card for the classic style", () => {
    expect(geometryFrom({ style: "classic", textSize: "24" })).toBeNull();
    expect(sidebarDockMinPx(null)).toBe(SIDEBAR_PX + 648);
  });

  it("uses Full's 46 em text measure, and ignores unknown values", () => {
    expect(sidebarDockMinPx(geometryFrom({ width: "full" }))).toBe(
      SIDEBAR_PX + 46 * 16 + 96,
    );
    expect(geometryFrom({ width: "huge", textSize: "x" })).toEqual({
      size: 16,
      width: "standard",
    });
  });

  it("scales with the browser's text size (the root font size)", () => {
    expect(sidebarDockMinPx(geometryFrom({}), 20)).toBe(
      SIDEBAR_PX + 33 * 20 + 120,
    );
  });
});
