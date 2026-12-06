/**
 * The table column floor (#505): the table view tells `table-node.scss`
 * how many columns have no stored width and the sum of those that do, so
 * a narrow page scrolls the table instead of splitting words.
 */
import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";

import { setColumnFloor } from "@/extensions/table-span/column-floor";
import { getHeadlessSchema } from "@/lib/headless/headless-schema";

const schema = getHeadlessSchema();

const cell = (colspan = 1, colwidth: number[] | null = null): JSONContent => ({
  type: "tableCell",
  attrs: { colspan, colwidth },
  content: [{ type: "paragraph" }],
});

const tableOf = (...firstRow: JSONContent[]) =>
  schema.nodeFromJSON({
    type: "table",
    content: [
      { type: "tableRow", content: firstRow },
      // Later rows never count: the first row sets the columns.
      { type: "tableRow", content: [cell(1, [999])] },
    ],
  });

const floor = (el: HTMLElement) => ({
  auto: el.style.getPropertyValue("--table-auto-cols"),
  fixed: el.style.getPropertyValue("--table-fixed-width"),
});

describe("setColumnFloor", () => {
  it("counts columns without a stored width", () => {
    const el = document.createElement("table");
    setColumnFloor(el, tableOf(cell(), cell(), cell()));
    expect(floor(el)).toEqual({ auto: "3", fixed: "0px" });
  });

  it("sums stored widths and counts the rest, across a colspan", () => {
    const el = document.createElement("table");
    setColumnFloor(el, tableOf(cell(2, [120, 0]), cell(1, [200]), cell()));
    expect(floor(el)).toEqual({ auto: "2", fixed: "320px" });
  });

  it("writes nothing when the floor is unchanged", async () => {
    const el = document.createElement("table");
    const node = tableOf(cell(), cell(1, [150]));
    setColumnFloor(el, node);
    const writes: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const r of records) writes.push(r.attributeName ?? "");
    });
    observer.observe(el, { attributes: true });
    setColumnFloor(el, node);
    // happy-dom delivers records on the next microtask.
    await Promise.resolve();
    observer.disconnect();
    expect(writes).toEqual([]);
    expect(floor(el)).toEqual({ auto: "1", fixed: "150px" });
  });
});
