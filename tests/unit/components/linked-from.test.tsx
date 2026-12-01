import { afterEach, describe, expect, it, mock } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { LinkedFrom, linkedFromRows } from "@/components/library/linked-from";
import { REVEAL_LINKED_FROM } from "@/lib/links/linked-from-events";
import type { Backlink } from "@/lib/platform/backlinks";
import { MemoryDocumentIndex } from "@/tests/helpers/memory-document-index";

/**
 * Linked from (search-linking §5): hidden at 0, collapsed to one row,
 * grouped by source section with the link text in bold, live on index
 * changes (debounced), and a row opens its source at that section.
 */
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = "ab".repeat(16);
const link = (over: Partial<Backlink> = {}): Backlink => ({
  srcDocId: "src",
  srcTitle: "Board notes",
  srcTocId: "h1",
  srcHeading: "Decisions",
  text: "Q4 budget",
  context: "We agreed to hold the Q4 budget flat.",
  ...over,
});

describe("linkedFromRows", () => {
  it("groups by source section, keeps order and counts documents", () => {
    const { rows, documents } = linkedFromRows(
      [
        link(),
        link({ text: "the budget", context: "and the budget too" }),
        link({ srcTocId: "h2", srcHeading: "Travel" }),
        link({ srcDocId: "other", srcTitle: " " }),
      ],
      "target",
    );
    expect(documents).toBe(2);
    expect(rows.map((r) => [r.srcDocId, r.tocId, r.title])).toEqual([
      ["src", "h1", "Board notes"],
      ["src", "h2", "Board notes"],
      ["other", "h1", "Untitled"],
    ]);
    expect(rows[0]?.texts).toEqual(["Q4 budget", "the budget"]);
  });

  it("names no section when the link sits under the title", () => {
    const { rows } = linkedFromRows([link({ srcHeading: "Board notes" })], "t");
    expect(rows[0]?.heading).toBeNull();
  });

  it("drops links from the document to itself", () => {
    expect(linkedFromRows([link({ srcDocId: "self" })], "self").documents).toBe(
      0,
    );
  });
});

const roots: Root[] = [];
const hosts: HTMLElement[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  for (const host of hosts.splice(0)) host.remove();
});

function mount(index: MemoryDocumentIndex, refreshMs = 10) {
  const onOpen = mock((_id: string, _toc: string | null, _t: string) => {});
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      createElement(LinkedFrom, {
        index,
        source: index,
        docId: "target",
        onOpen,
        refreshMs,
      }),
    );
  });
  return { host, onOpen };
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

function library() {
  return new MemoryDocumentIndex({
    items: [
      { id: "target", title: "Q4 budget", createdAt: 1, linkKey: KEY },
      {
        id: "src",
        title: "Board notes",
        createdAt: 2,
        linkKey: "cd".repeat(16),
      },
    ],
  });
}

describe("LinkedFrom", () => {
  it("renders nothing until something links here", async () => {
    const index = library();
    const { host } = mount(index);
    await flush();
    expect(host.querySelector("section")).toBeNull();
  });

  it("is a region labelled by its heading, collapsed, then lists rows", async () => {
    const index = library();
    index.setLinks("src", [
      {
        targetKey: KEY,
        srcTocId: "h1",
        srcHeading: "Decisions",
        text: "Q4 budget",
        context: "We agreed to hold the Q4 budget flat.",
      },
    ]);
    const { host, onOpen } = mount(index);
    await flush();
    const section = host.querySelector("section");
    const heading = section?.querySelector("h2");
    expect(section?.getAttribute("aria-labelledby")).toBe(heading?.id ?? "");
    expect(section?.hasAttribute("data-region")).toBe(true);
    const toggle = heading?.querySelector("button");
    expect(toggle?.textContent).toBe("Linked from 1 document");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    const list = host.querySelector("ul");
    expect(list?.hidden).toBe(true);
    expect(toggle?.getAttribute("aria-controls")).toBe(list?.id ?? "");

    act(() => toggle?.click());
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(list?.hidden).toBe(false);
    const row = host.querySelector<HTMLElement>("[role=link]");
    expect(row?.textContent).toContain("Board notes");
    expect(row?.textContent).toContain("Decisions");
    expect(row?.querySelector(".linked-from-context b")?.textContent).toBe(
      "Q4 budget",
    );
    act(() => row?.click());
    expect(onOpen).toHaveBeenCalledWith("src", "h1", "Board notes");
  });

  it("keeps reading through a steady stream of changes (never starves)", async () => {
    const index = library();
    const backlinks = mock(index.backlinks.bind(index));
    index.backlinks = backlinks;
    mount(index, 20);
    await flush();
    // A change every 5 ms for 150 ms, like a derive drain's fan-out.
    await act(async () => {
      for (let n = 0; n < 30; n += 1) {
        index.setLinks("src", [
          { targetKey: KEY, text: `t${n}`, context: "c" },
        ]);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    });
    await flush();
    // About one read per 20 ms window, never one per change.
    const reads = backlinks.mock.calls.length - 1;
    expect(reads).toBeGreaterThanOrEqual(3);
    expect(reads).toBeLessThan(30);
  });

  it("shows the storage's count and says when the rows were cut", async () => {
    const index = library();
    index.backlinks = async () => ({
      links: [link({ srcDocId: "src" })],
      documents: 12_345,
      capped: true,
    });
    const { host } = mount(index);
    await flush();
    const toggle = host.querySelector("h2 button");
    expect(toggle?.textContent).toBe("Linked from 12,345 documents");
    act(() => (toggle as HTMLButtonElement | null)?.click());
    expect(host.querySelector(".linked-from-capped")?.textContent).toBe(
      "Showing 1 of the links.",
    );
  });

  it("Links to This Document expands it and focuses its first row", async () => {
    const index = library();
    index.setLinks("src", [
      { targetKey: KEY, srcTocId: "h1", text: "Q4 budget", context: "c" },
    ]);
    const { host } = mount(index);
    await flush();
    const section = host.querySelector<HTMLElement>("section");
    expect(section?.dataset.count).toBe("1");
    const scrolled: ScrollIntoViewOptions[] = [];
    if (section)
      section.scrollIntoView = (options) => {
        scrolled.push(options as ScrollIntoViewOptions);
      };
    act(() => {
      window.dispatchEvent(new CustomEvent(REVEAL_LINKED_FROM));
    });
    expect(host.querySelector("h2 button")?.getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(scrolled).toEqual([{ block: "start" }]);
    expect(document.activeElement).toBe(host.querySelector(".linked-from-row"));
  });

  it("updates after the index changes, once per burst", async () => {
    const index = library();
    const backlinks = mock(index.backlinks.bind(index));
    index.backlinks = backlinks;
    const { host } = mount(index, 20);
    await flush();
    expect(backlinks).toHaveBeenCalledTimes(1);
    for (const n of [1, 2, 3]) {
      index.setLinks("src", [
        { targetKey: KEY, text: `t${n}`, context: `c${n}` },
      ]);
    }
    await flush();
    expect(backlinks).toHaveBeenCalledTimes(2);
    expect(host.querySelector("h2")?.textContent).toBe(
      "Linked from 1 document",
    );
    // A source moved to the Trash stops counting.
    await act(async () => {
      await index.trash(["src"]);
    });
    await flush();
    expect(host.querySelector("section")).toBeNull();
  });
});
