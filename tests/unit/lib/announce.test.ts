import { beforeEach, describe, expect, it } from "bun:test";

import { announce, dismissNotice, getNotice } from "@/lib/announce";

// Other files share this DOM (and may already have made the announcer's
// node): start each test with no status nodes, so the announcer makes a
// fresh one.
beforeEach(() => {
  for (const node of document.body.querySelectorAll('[role="status"]')) {
    node.remove();
  }
});
const regions = () =>
  Array.from(document.body.querySelectorAll('[role="status"]'));
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe("announce", () => {
  it("speaks through one persistent polite status node", async () => {
    announce("Saved format ‘Callout’");
    expect(regions()).toHaveLength(1);
    const node = regions()[0] as HTMLElement;
    expect(node.getAttribute("aria-live")).toBe("polite");
    expect(node.className).toBe("sr-only");
    // Set after a moment: a node filled in the tick it is created is
    // often not read.
    expect(node.textContent).toBe("");
    await settle();
    expect(node.textContent).toBe("Saved format ‘Callout’");

    // The same message again: cleared first, so it is read again.
    announce("Saved format ‘Callout’");
    expect(node.textContent).toBe("");
    await settle();
    expect(node.textContent).toBe("Saved format ‘Callout’");
    expect(regions()).toHaveLength(1);
  });

  it("only the last of quick calls is spoken, and a removed node comes back", async () => {
    announce("first");
    announce("second");
    await settle();
    const node = regions()[0] as HTMLElement;
    expect(node.textContent).toBe("second");

    node.remove();
    announce("third");
    await settle();
    expect(regions()).toHaveLength(1);
    expect(regions()[0]?.textContent).toBe("third");
  });

  it("a notice that continues the pill's own text keeps that pill", async () => {
    announce("Moved to Trash");
    const first = getNotice();
    // The same message again restarts the pill (a new notice).
    announce("Moved to Trash");
    expect(getNotice()?.id).not.toBe(first?.id);
    const second = getNotice();
    // `continues` with the same pill text keeps it, and is still spoken.
    announce("Moved “a” to Trash. Undo with ⌘Z.", {
      pill: "Moved to Trash",
      continues: true,
    });
    expect(getNotice()?.id).toBe(second?.id);
    await settle();
    expect(regions()[0]?.textContent).toBe("Moved “a” to Trash. Undo with ⌘Z.");
    // Other text, or a pill with an action, is a new notice.
    announce("Something else", { continues: true });
    expect(getNotice()?.id).not.toBe(second?.id);
    const third = getNotice();
    announce("Something else", {
      continues: true,
      action: { label: "Undo", run: () => {} },
    });
    expect(getNotice()?.id).not.toBe(third?.id);
    // Nothing showing: a new notice.
    dismissNotice();
    announce("Something else", { continues: true });
    expect(getNotice()?.id).not.toBe(third?.id);
    dismissNotice();
  });
});
