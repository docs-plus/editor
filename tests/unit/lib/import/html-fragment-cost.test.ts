/**
 * `fragmentCost` counts what the HTML tokenizer makes of a fragment,
 * without a DOM, never fewer start tags or attributes than the parser
 * (Chromium cross-checks it on random tag soup in `import-sanitizer.spec.ts`).
 */
import { describe, expect, test } from "bun:test";

import { fragmentCost } from "@/lib/import/html-handoff";

const cost = (html: string) => fragmentCost(html);

describe("fragmentCost", () => {
  test("start tags and their attributes; end tags, comments and text don't count", () => {
    expect(cost("plain text")).toEqual({
      items: 0,
      maxAttributes: 0,
      maxDepth: 0,
    });
    expect(cost('<p class="a" id=b>x</p><!-- <b> -->')).toMatchObject({
      items: 4, // p + 2 attributes, plus the <b> in the comment (over, never under)
      maxAttributes: 2,
    });
    expect(cost("</p a b c>").items).toBe(0);
  });

  test("attribute boundaries as the tokenizer sees them", () => {
    // No space after a quoted value, and `/` between names.
    expect(cost('<p a="1"b="2"c=\'3\'>').maxAttributes).toBe(3);
    expect(cost("<p/a/b/c>").maxAttributes).toBe(3);
    // A quote inside a name is part of the name, not a value.
    expect(cost('<p a"b c d>').maxAttributes).toBe(3);
    // A `>` inside a quoted value doesn't end the tag.
    expect(cost('<p title="a > b" c>').maxAttributes).toBe(2);
    // An unquoted value runs to a space; `=` with no name starts one.
    expect(cost("<p a=1 =b c = d>").maxAttributes).toBe(3);
  });

  test("depth: each name's open tags less its end tags; void elements never open", () => {
    expect(cost("<div><div><p>x</p></div></div>").maxDepth).toBe(3);
    expect(cost("<p>a<br>b<img src=x><hr></p>").maxDepth).toBe(1);
    // A stray end tag closes nothing (the parser ignores it).
    expect(cost("</b></b><b><b><b>").maxDepth).toBe(3);
    // Unclosed elements stay counted.
    expect(cost("<li>a<li>b<li>c").maxDepth).toBe(3);
  });
});
