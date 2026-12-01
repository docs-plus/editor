/**
 * The preflight's image reference scan (IM1, review of #359): the
 * references it finds, and linear time on input built to make a regular
 * expression re-scan every line (`![[` and `![a](` repeated, 1 MiB). A
 * clock budget, so it runs serially (`SERIAL_FILES`).
 */
import { expect, test } from "bun:test";

import { imageRefsOf } from "@/lib/import/image-refs";
import { EMBED_SCHEME } from "@/lib/import/markdown-prepass";
import { budget, fastestOf } from "@/tests/helpers/time-budget";

test("finds relative images and image embeds; skips remote and note embeds", () => {
  expect(
    imageRefsOf(
      [
        '![a](pics/one.png) ![b](<my pic.png> "t") ![c](https://x.test/r.png)',
        "![[two.png|300]] ![[Some note]] ![d](//cdn.test/x.png)",
        "![broken](no-close.png",
      ].join("\n"),
    ),
  ).toEqual(["pics/one.png", "my pic.png", `${EMBED_SCHEME}two.png`]);
});

const MiB = 1024 * 1024;

for (const [name, unit] of [
  ["![[ repeated", "![["],
  ["![a]( repeated", "![a]("],
  ["![ repeated with ] far away", "!["],
] as const) {
  test(`linear on 1 MiB of ${name}`, () => {
    const text = unit.repeat(Math.ceil(MiB / unit.length));
    const limit = budget(150);
    const ms = fastestOf(() => {
      const start = performance.now();
      imageRefsOf(`${text}]`);
      return performance.now() - start;
    }, limit);
    expect(ms).toBeLessThan(limit);
  });
}
