/**
 * The presence bar (P4.7; details §8.2): the avatar row, the People list,
 * viewers, "View only", names shown as text, and no re-render when a
 * caret moves (plan P4.7's exit criterion).
 */
import { afterEach, describe, expect, it } from "bun:test";

import { act, createElement, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";

import type {
  AwarenessLike,
  PresenceSource,
} from "@/lib/presence/presence-store";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** A hand-driven awareness: `set` replaces a client's state and emits. */
function fakeAwareness(selfId = 1) {
  const states = new Map<number, unknown>();
  const listeners = new Set<() => void>();
  const awareness: AwarenessLike = {
    clientID: selfId,
    getStates: () => states,
    on: (_event, listener) => listeners.add(listener),
    off: (_event, listener) => listeners.delete(listener),
  };
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    awareness,
    set(id: number, state: unknown) {
      states.set(id, state);
      emit();
    },
    remove(id: number) {
      states.delete(id);
      emit();
    },
    listeners,
  };
}

const person = (name: string, extra: Record<string, unknown> = {}) => ({
  user: { name, color: "#81C784" },
  cursor: { head: { item: null }, anchor: { item: null } },
  ...extra,
});

/** Your own name in these tests (the identity the source carries). */
let SELF = "Me";

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  SELF = "Me";
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
});

async function render(source: PresenceSource, onRender?: () => void) {
  const { PresenceBar } = await import("@/components/presence/presence-bar");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => {
    root.render(
      createElement(
        Profiler,
        { id: "presence", onRender: () => onRender?.() },
        createElement(PresenceBar, { source, editor: null }),
      ),
    );
  });
  return container;
}

const openList = async (container: HTMLElement) => {
  const trigger = container.querySelector<HTMLButtonElement>(".presence-row");
  await act(async () => {
    trigger?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return document.querySelector(".presence-popover") as HTMLElement | null;
};

describe("presence bar", () => {
  it("is empty when you're alone, and says View only on a view link", async () => {
    const alone = fakeAwareness();
    alone.set(1, person("Me"));
    const container = await render({
      awareness: alone.awareness,
      readOnly: false,
      identity: { name: SELF, color: "#E57373" },
    });
    expect(container.querySelector("[data-presence]")).toBeNull();
    act(() => mounted?.root.unmount());
    mounted = null;
    const viewing = await render({
      awareness: alone.awareness,
      readOnly: true,
      identity: { name: SELF, color: "#E57373" },
    });
    expect(viewing.textContent).toBe("View only");
  });

  it("shows up to 4 avatars, then +N, with one accessible name", async () => {
    const fake = fakeAwareness();
    fake.set(1, person("Me"));
    for (const [id, name] of [
      [2, "ana"],
      [3, "Bo"],
      [4, "Cy"],
      [5, "Di"],
      [6, "Ed"],
      [7, "Fi"],
    ] as const)
      fake.set(id, person(name));
    const container = await render({
      awareness: fake.awareness,
      readOnly: false,
      identity: { name: SELF, color: "#E57373" },
    });
    const avatars = container.querySelectorAll(
      ".presence-row .presence-avatar",
    );
    expect([...avatars].map((node) => node.textContent)).toEqual([
      "A",
      "B",
      "C",
      "D",
    ]);
    expect(container.querySelector(".presence-more")?.textContent).toBe("+2");
    expect(
      container.querySelector(".presence-row")?.getAttribute("aria-label"),
    ).toBe("6 other people here: ana, Bo, Cy, Di and 2 more. Show people");
  });

  it("lists people: Names aren't verified, viewers, Go to, cleaned names as text", async () => {
    SELF = "Sam";
    const fake = fakeAwareness();
    fake.set(1, person("Sam"));
    fake.set(2, person("Sam"));
    fake.set(3, person("Vi", { viewer: true }));
    fake.set(4, person("No cursor", { cursor: null }));
    fake.set(5, person("<b>bold</b>‮gnp.exe"));
    const container = await render({
      awareness: fake.awareness,
      readOnly: false,
      identity: { name: SELF, color: "#E57373" },
    });
    const list = await openList(container);
    expect(list?.textContent).toContain("Names aren't verified.");
    const rows = [...(list?.querySelectorAll(".presence-person") ?? [])];
    expect(
      rows.map((row) => row.querySelector(".presence-name")?.textContent),
    ).toEqual([
      "Sam (you)",
      "Sam (2)",
      "Vi",
      "No cursor",
      "<b>bold</b> gnp.exe",
    ]);
    // Never parsed as HTML.
    expect(list?.querySelector("b")).toBeNull();
    // A viewer has no Go to; one without a cursor has it disabled.
    expect(rows[2].hasAttribute("data-viewer")).toBe(true);
    expect(rows[2].querySelector(".presence-go")).toBeNull();
    expect(rows[2].textContent).toContain("Viewer");
    const go = (row: Element) =>
      row.querySelector<HTMLButtonElement>(".presence-go");
    expect(go(rows[1])?.disabled).toBe(false);
    expect(go(rows[1])?.getAttribute("aria-label")).toBe("Go to Sam (2)");
    expect(go(rows[3])?.disabled).toBe(true);
  });

  it("a caret moving re-renders nothing; a join does", async () => {
    const fake = fakeAwareness();
    fake.set(1, person("Me"));
    fake.set(2, person("Ana"));
    let renders = 0;
    await render(
      {
        awareness: fake.awareness,
        readOnly: false,
        identity: { name: SELF, color: "#E57373" },
      },
      () => {
        renders += 1;
      },
    );
    const settled = renders;
    await act(async () => {
      for (let i = 0; i < 100; i += 1)
        fake.set(2, person("Ana", { cursor: { head: { i }, anchor: { i } } }));
    });
    expect(renders).toBe(settled);
    await act(async () => {
      fake.set(3, person("Bo"));
    });
    expect(renders).toBe(settled + 1);
  });

  it("stops listening when unmounted", async () => {
    const fake = fakeAwareness();
    fake.set(1, person("Me"));
    fake.set(2, person("Ana"));
    await render({
      awareness: fake.awareness,
      readOnly: false,
      identity: { name: SELF, color: "#E57373" },
    });
    expect(fake.listeners.size).toBe(1);
    act(() => mounted?.root.unmount());
    mounted = null;
    expect(fake.listeners.size).toBe(0);
  });
});
