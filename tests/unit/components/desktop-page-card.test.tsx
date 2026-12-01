import { afterEach, describe, expect, it } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { usePageCard } from "@/components/desktop/desktop-linked-from";

/**
 * Linked from portals into the document's page card (LK4). The card can
 * appear after the shell (the skeleton first) and can be replaced (the
 * editor re-rendering its page): the hook follows it, so the section is
 * never left in a detached card.
 */
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const nodes: HTMLElement[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  for (const node of nodes.splice(0)) node.remove();
});

const seen: (HTMLElement | null)[] = [];
function Probe({ docId }: { docId: string }) {
  seen.push(usePageCard(docId));
  return null;
}

function page() {
  const main = document.createElement("div");
  main.className = "dk-main";
  const doc = document.createElement("div");
  doc.className = "dk-doc";
  doc.dataset.documentId = "d-1";
  const frame = document.createElement("div");
  doc.append(frame);
  main.append(doc);
  document.body.append(main);
  nodes.push(main);
  return frame;
}

function card() {
  const node = document.createElement("div");
  node.className = "document-editor-content";
  node.append(document.createElement("div"));
  return node;
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

describe("usePageCard", () => {
  it("finds a card that renders after it, and follows a replaced one", async () => {
    const frame = page();
    seen.length = 0;
    const host = document.createElement("div");
    document.body.append(host);
    nodes.push(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(createElement(Probe, { docId: "d-1" })));
    expect(seen.at(-1)).toBeNull();

    const first = card();
    frame.append(first);
    await settle();
    expect(seen.at(-1)).toBe(first);

    // The editor re-renders its page: a new card replaces the old one.
    const second = card();
    first.replaceWith(second);
    await settle();
    expect(seen.at(-1)).toBe(second);

    // Gone (the skeleton again), then back.
    second.remove();
    await settle();
    expect(seen.at(-1)).toBeNull();
    const third = card();
    frame.append(third);
    await settle();
    expect(seen.at(-1)).toBe(third);
  });

  it("ignores changes inside the card (typing costs nothing)", async () => {
    const frame = page();
    const first = card();
    frame.append(first);
    seen.length = 0;
    const host = document.createElement("div");
    document.body.append(host);
    nodes.push(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(createElement(Probe, { docId: "d-1" })));
    await settle();
    const renders = seen.length;
    for (let i = 0; i < 20; i += 1) {
      first.firstElementChild?.append(document.createElement("p"));
    }
    await settle();
    expect(seen.length).toBe(renders);
    expect(seen.at(-1)).toBe(first);
  });
});
