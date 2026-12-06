import type { Node as PMNode } from "@tiptap/pm/model";

/**
 * A table's narrowest width that still gives every column without a
 * stored width `--table-col-min` (#505), read by `table-node.scss`:
 * `--table-fixed-width` is the sum of the stored (resized) widths and
 * `--table-auto-cols` counts the rest. Under `table-layout: fixed` cells
 * ignore `min-width`, so a narrow page squeezed every column and split
 * words; now the table grows past the page and scrolls in its wrapper.
 *
 * Counted from the first row, as Tiptap's `updateColumns` does, so it is
 * one pass over that row's cells, never the whole table.
 */
export function setColumnFloor(table: HTMLElement, node: PMNode): void {
  let auto = 0;
  let fixed = 0;
  node.firstChild?.forEach((cell) => {
    const { colspan, colwidth } = cell.attrs as {
      colspan: number;
      colwidth: number[] | null;
    };
    for (let i = 0; i < colspan; i += 1) {
      const width = colwidth?.[i];
      if (width) fixed += width;
      else auto += 1;
    }
  });
  const autoCols = String(auto);
  const fixedWidth = `${fixed}px`;
  const { style } = table;
  if (style.getPropertyValue("--table-auto-cols") !== autoCols) {
    style.setProperty("--table-auto-cols", autoCols);
  }
  if (style.getPropertyValue("--table-fixed-width") !== fixedWidth) {
    style.setProperty("--table-fixed-width", fixedWidth);
  }
}
