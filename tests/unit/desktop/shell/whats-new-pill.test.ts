/** OB3: when the What's New pill shows (onboarding design §1.5). */
import { describe, expect, test } from "bun:test";

import { whatsNewMessage } from "@/components/desktop/whats-new-pill";
import {
  notesVersionsIn,
  parseVersion,
  whatsNewDecision,
} from "@/desktop/main/whats-new-pill";

/** Notes are bundled for `current` unless a test says otherwise. */
const decide = (
  current: string,
  lastSeen: string | null,
  firstRun = false,
  notes: readonly string[] = [current],
) => whatsNewDecision({ current, lastSeen, firstRun, notes });

describe("whatsNewDecision", () => {
  test("a minor or major release shows once, named major.minor", () => {
    expect(decide("1.4.0", "1.3.7")).toEqual({
      release: "1.4",
      markSeen: false,
    });
    expect(decide("2.0.0", "1.9.1")).toEqual({
      release: "2.0",
      markSeen: false,
    });
    expect(decide("0.3.0-beta.1", "0.2.0")).toEqual({
      release: "0.3",
      markSeen: false,
    });
  });

  test("a patch or a prerelease step: no pill, marked seen", () => {
    expect(decide("1.4.1", "1.4.0")).toEqual({ release: null, markSeen: true });
    expect(decide("0.2.0-beta.2", "0.2.0-beta.1")).toEqual({
      release: null,
      markSeen: true,
    });
    expect(decide("0.2.0", "0.2.0-beta.3")).toEqual({
      release: null,
      markSeen: true,
    });
  });

  test("a downgrade or the same version: nothing, the newer stays seen", () => {
    expect(decide("1.3.0", "1.4.0")).toEqual({
      release: null,
      markSeen: false,
    });
    expect(decide("1.4.0-beta.2", "1.4.0")).toEqual({
      release: null,
      markSeen: false,
    });
    expect(decide("1.4.0", "1.4.0")).toEqual({
      release: null,
      markSeen: false,
    });
  });

  test("the first run and a library with no record start counting here", () => {
    expect(decide("1.4.0", null)).toEqual({ release: null, markSeen: true });
    expect(decide("1.4.0", "1.3.0", true)).toEqual({
      release: null,
      markSeen: true,
    });
  });

  test("versions that don't parse never show anything", () => {
    expect(decide("dev", "1.0.0")).toEqual({ release: null, markSeen: false });
    expect(decide("1.4.0", "junk")).toEqual({ release: null, markSeen: true });
    expect(parseVersion("1.2.3.4")).toBeNull();
    expect(parseVersion(`1.2.3-${"a".repeat(70)}`)).toBeNull();
  });

  test("no bundled notes for this version: no pill, recorded as seen", () => {
    expect(decide("1.4.0-beta.1", "1.3.2", false, ["1.3.2"])).toEqual({
      release: null,
      markSeen: true,
    });
  });

  test("notesVersionsIn reads desktop/whats-new's file names", () => {
    expect(
      notesVersionsIn(["README.md", "1.4.0.md", "0.2.0-beta.1.md", "x.txt"]),
    ).toEqual(["1.4.0", "0.2.0-beta.1"]);
  });

  test("the copy (§5.2)", () => {
    expect(whatsNewMessage("1.4")).toBe("TinyDocy is updated to 1.4.");
  });
});

describe("scheduleWhatsNewPill", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("shows after the delay with its action, once, and reports it", async () => {
    const { dismissNotice, getNotice } = await import("@/lib/announce");
    const { scheduleWhatsNewPill } = await import(
      "@/components/desktop/whats-new-pill"
    );
    dismissNotice();
    let shown = 0;
    let opened = 0;
    scheduleWhatsNewPill({
      release: "1.4",
      open: () => {
        opened += 1;
      },
      onShown: () => {
        shown += 1;
      },
      delayMs: 10,
    });
    expect(getNotice()).toBeNull();
    await wait(30);
    expect(getNotice()?.text).toBe("TinyDocy is updated to 1.4.");
    expect(getNotice()?.action?.label).toBe("What's New");
    getNotice()?.action?.run();
    expect([shown, opened]).toEqual([1, 1]);
    dismissNotice();
  });

  test("waits for another pill to clear; cancel stops it", async () => {
    const { announce, dismissNotice, getNotice } = await import(
      "@/lib/announce"
    );
    const { scheduleWhatsNewPill } = await import(
      "@/components/desktop/whats-new-pill"
    );
    announce("Moved “Q4 plan” to Trash.");
    let shown = 0;
    scheduleWhatsNewPill({
      release: "1.4",
      open: () => undefined,
      onShown: () => {
        shown += 1;
      },
      delayMs: 10,
    });
    await wait(30);
    expect(shown).toBe(0);
    dismissNotice();
    await wait(20);
    expect(shown).toBe(1);
    expect(getNotice()?.text).toBe("TinyDocy is updated to 1.4.");
    dismissNotice();

    const cancel = scheduleWhatsNewPill({
      release: "2.0",
      open: () => undefined,
      onShown: () => {
        shown += 1;
      },
      delayMs: 10,
    });
    cancel();
    await wait(30);
    expect(shown).toBe(1);
  });
});

describe("whatsNewOnce (#285 review)", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("a document → list → document trip shows the pill once", async () => {
    const { dismissNotice } = await import("@/lib/announce");
    const { whatsNewOnce } = await import(
      "@/components/desktop/whats-new-pill"
    );
    dismissNotice();
    let shown = 0;
    const pill = whatsNewOnce({
      release: "1.4",
      open: () => undefined,
      onShown: () => {
        shown += 1;
      },
      delayMs: 10,
    });
    pill.arm(); // the first document
    pill.arm(); // back from a list, before it showed
    await wait(30);
    expect(shown).toBe(1);
    dismissNotice();
    pill.arm(); // another document after it showed
    await wait(30);
    expect(shown).toBe(1);
    pill.dispose();
  });

  test("dispose before it shows cancels it", async () => {
    const { dismissNotice } = await import("@/lib/announce");
    const { whatsNewOnce } = await import(
      "@/components/desktop/whats-new-pill"
    );
    dismissNotice();
    let shown = 0;
    const pill = whatsNewOnce({
      release: "1.4",
      open: () => undefined,
      onShown: () => {
        shown += 1;
      },
      delayMs: 10,
    });
    pill.arm();
    pill.dispose();
    await wait(30);
    expect(shown).toBe(0);
  });
});
