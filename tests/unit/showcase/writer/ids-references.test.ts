import { describe, expect, it } from "bun:test";

import { ID_PATTERN } from "@/lib/comments/model";
import { isNewDocumentId } from "@/lib/platform/document-id";
import { isValidUserDocumentId } from "@/lib/security/doc-id-validator";
import { showcaseHref } from "@/lib/showcase/types";
import { showcaseDocId, stableId } from "@/lib/showcase/writer/ids";
import {
  parseShowcaseRef,
  type RefTarget,
  resolveReferences,
  sandboxDocUrl,
} from "@/lib/showcase/writer/references";

describe("showcase document ids", () => {
  it("derives the same valid id from the same namespace and slug", () => {
    const id = showcaseDocId("showcase", "launch-plan");
    expect(id).toBe(showcaseDocId("showcase", "launch-plan"));
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(isValidUserDocumentId(id)).toBe(true);
    expect(isNewDocumentId(id)).toBe(true);
  });

  it("differs by namespace and by slug", () => {
    const ids = new Set([
      showcaseDocId("showcase", "a"),
      showcaseDocId("showcase", "b"),
      showcaseDocId("demo", "a"),
    ]);
    expect(ids.size).toBe(3);
  });

  it("refuses namespaces and slugs outside the rules", () => {
    expect(() => showcaseDocId("Show Case", "a")).toThrow(/namespace/);
    expect(() => showcaseDocId("showcase", "../a")).toThrow(/slug/);
    expect(() => showcaseDocId("showcase", "")).toThrow(/slug/);
  });

  it("makes comment-model ids", () => {
    const id = stableId("thread", "doc", "0");
    expect(id).toMatch(ID_PATTERN);
    expect(id).toBe(stableId("thread", "doc", "0"));
    expect(id).not.toBe(stableId("thread", "doc", "1"));
  });
});

describe("showcase references", () => {
  const SITE = "https://sandbox.example";
  const targets = new Map<string, RefTarget>([
    ["plan", { id: "id-plan", title: "Plan", headingIds: new Set(["h-1"]) }],
    ["notes", { id: "id-notes", title: "Notes", headingIds: new Set() }],
  ]);
  const doc = (...content: object[]) => ({
    type: "doc",
    content: [{ type: "paragraph", content }],
  });
  const linked = (href: string) => ({
    type: "text",
    text: "x",
    marks: [
      { type: "bold" },
      { type: "hyperlink", attrs: { href, target: null } },
    ],
  });
  const resolve = (content: object) =>
    resolveReferences(content, { slug: "self", targets, site: SITE });

  it("builds the sandbox link: ?doc=<id> and the heading as the fragment", () => {
    expect(sandboxDocUrl(SITE, "abc")).toBe(`${SITE}/?doc=abc`);
    expect(sandboxDocUrl(SITE, "abc", "h-1")).toBe(`${SITE}/?doc=abc#h-1`);
    expect(parseShowcaseRef(showcaseHref("plan", "h-1"))).toEqual({
      slug: "plan",
      headingId: "h-1",
    });
    expect(parseShowcaseRef("https://example.com")).toBeNull();
  });

  it("rewrites showcase links and keeps the other marks and attributes", () => {
    const result = resolve(doc(linked(showcaseHref("plan", "h-1"))));
    expect(result.problems).toEqual([]);
    expect(result.links).toBe(1);
    expect(result.content.content?.[0].content?.[0].marks).toEqual([
      { type: "bold" },
      {
        type: "hyperlink",
        attrs: { href: `${SITE}/?doc=id-plan#h-1`, target: null },
      },
    ]);
  });

  it("leaves web links alone", () => {
    const result = resolve(doc(linked("https://example.com/a")));
    expect(result.links).toBe(0);
    expect(result.problems).toEqual([]);
  });

  it("turns a chip into its label, or its target's title, linked to the target", () => {
    const result = resolve(
      doc(
        {
          type: "docChip",
          attrs: { href: showcaseHref("plan"), label: " Our plan " },
        },
        { type: "docChip", attrs: { href: showcaseHref("notes"), label: "" } },
      ),
    );
    expect(result.chips).toBe(2);
    expect(result.content.content?.[0].content).toEqual([
      {
        type: "text",
        text: "Our plan",
        marks: [{ type: "hyperlink", attrs: { href: `${SITE}/?doc=id-plan` } }],
      },
      {
        type: "text",
        text: "Notes",
        marks: [
          { type: "hyperlink", attrs: { href: `${SITE}/?doc=id-notes` } },
        ],
      },
    ]);
  });

  it("refuses unknown documents, unknown headings and chips it can't convert", () => {
    const result = resolve(
      doc(
        linked(showcaseHref("nowhere")),
        linked(showcaseHref("notes", "missing")),
        { type: "docChip", attrs: { href: "tinydocy:doc/0123", label: "x" } },
      ),
    );
    expect(result.problems).toHaveLength(3);
    expect(result.problems.join("\n")).toContain('unknown document "nowhere"');
    expect(result.problems.join("\n")).toContain('heading "missing"');
    expect(result.problems.join("\n")).toContain("not a showcase: reference");
  });

  it("refuses a showcase reference left anywhere else", () => {
    const result = resolve({
      type: "doc",
      content: [{ type: "image", attrs: { src: showcaseHref("plan") } }],
    });
    expect(result.problems[0]).toContain("unresolved reference at image.src");
  });
});
