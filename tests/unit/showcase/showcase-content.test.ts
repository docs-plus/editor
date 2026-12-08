import { describe, expect, spyOn, test } from "bun:test";

import type { Node as PMNode } from "@tiptap/pm/model";
import * as Y from "yjs";

import {
  DOCUMENT_FRAGMENT,
  getHeadlessSchema,
  jsonToYDoc,
} from "@/lib/headless/headless-schema";
import { CARET_COLORS } from "@/lib/identity-rules";
import {
  isAllowedMarkKey,
  isAllowedNodeName,
  LIBRARY_NODE_NAMES,
} from "@/lib/schema-names";
import { repairKnownMisfit } from "@/lib/schema-repair";
import { buildShowcase } from "@/lib/showcase/content";
import {
  SHOWCASE_EXCLUDED_MARKS,
  SHOWCASE_EXCLUDED_NODES,
  SHOWCASE_FEATURES,
} from "@/lib/showcase/content/inventory";
import {
  BUNDLED_MEDIA,
  EMBEDS,
  SHOWCASE_MEDIA_SRCS,
} from "@/lib/showcase/content/media";
import { SHOWCASE_REF_SCHEME, type ShowcaseDoc } from "@/lib/showcase/types";

/** Encoded Yjs size budget per document, well under the 8 MiB cap. */
const DOC_BUDGET_BYTES = 24 * 1024;
/** All documents together: the whole showcase stays a fast first load. */
const TOTAL_BUDGET_BYTES = 96 * 1024;

/** A bundled video or audio file stays a small download. */
const MEDIA_FILE_BUDGET_BYTES = 300 * 1024;
const EMBED_NODES = new Set(["youtube", "vimeo", "soundcloud", "spotify", "x"]);

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const showcase = buildShowcase();
const schema = getHeadlessSchema();
const nodeOf = (doc: ShowcaseDoc): PMNode => schema.nodeFromJSON(doc.content);

/** Every node of the document, the root included. */
function allNodes(root: PMNode): PMNode[] {
  const nodes = [root];
  root.descendants((node) => {
    nodes.push(node);
  });
  return nodes;
}

function textblocks(root: PMNode): string[] {
  const texts: string[] = [];
  root.descendants((node) => {
    if (node.isTextblock) texts.push(node.textContent);
  });
  return texts;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  for (
    let index = haystack.indexOf(needle);
    index !== -1;
    index = haystack.indexOf(needle, index + 1)
  ) {
    count++;
  }
  return count;
}

/** Every `showcase:` reference: hyperlink hrefs and chip hrefs. */
function showcaseRefs(root: PMNode): string[] {
  const refs: string[] = [];
  for (const node of allNodes(root)) {
    const values = [
      ...node.marks
        .filter((mark) => mark.type.name === "hyperlink")
        .map((mark) => String(mark.attrs.href)),
      ...(node.type.name === "docChip" ? [String(node.attrs.href)] : []),
    ];
    refs.push(
      ...values.filter((value) => value.startsWith(SHOWCASE_REF_SCHEME)),
    );
  }
  return refs;
}

function headingIdsOf(root: PMNode): string[] {
  return allNodes(root)
    .filter((node) => node.type.name === "heading")
    .map((node) => String(node.attrs.id));
}

const sizeOf = (doc: ShowcaseDoc) =>
  Y.encodeStateAsUpdate(jsonToYDoc(doc.content)).byteLength;

describe("showcase content", () => {
  describe.each(showcase.docs.map((doc) => [doc.slug, doc] as const))(
    "%s",
    (_slug, doc) => {
      test("parses against the headless schema", () => {
        expect(() => nodeOf(doc).check()).not.toThrow();
      });

      test("needs no schema repair once stored in Yjs", () => {
        const ydoc = jsonToYDoc(doc.content);
        const before = Y.encodeStateAsUpdate(ydoc);
        expect(
          repairKnownMisfit(ydoc.getXmlFragment(DOCUMENT_FRAGMENT), schema),
        ).toBe("none");
        expect(Y.encodeStateAsUpdate(ydoc)).toEqual(before);
      });

      test("is title-first, with the tab title as its title", () => {
        const first = nodeOf(doc).firstChild;
        expect(first?.type.name).toBe("heading");
        expect(first?.attrs.level).toBe(1);
        expect(first?.textContent).toBe(doc.title);
      });

      test("gives every heading a unique, stable, UUID-shaped id", () => {
        const headings = allNodes(nodeOf(doc)).filter(
          (node) => node.type.name === "heading",
        );
        const ids = headings.map((node) => node.attrs.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const heading of headings) {
          expect(heading.attrs.id).toMatch(UUID);
          expect(heading.attrs["data-toc-id"]).toBe(heading.attrs.id);
        }
      });

      test("uses only names the sandbox server accepts, besides labelled chips", () => {
        for (const node of allNodes(nodeOf(doc))) {
          const name = node.type.name;
          if (LIBRARY_NODE_NAMES.has(name)) {
            expect(String(node.attrs.label).length).toBeGreaterThan(0);
          } else if (name !== "text") {
            expect(isAllowedNodeName(name)).toBe(true);
          }
          for (const mark of node.marks) {
            expect(isAllowedMarkKey(mark.type.name)).toBe(true);
          }
        }
      });

      test("links only to example hosts, the showcase or bundled files", () => {
        for (const node of allNodes(nodeOf(doc))) {
          for (const mark of node.marks) {
            if (mark.type.name !== "hyperlink") continue;
            expect(String(mark.attrs.href)).toMatch(
              /^(?:showcase:|https:\/\/example\.(?:com|org)\/|mailto:[^@]+@example\.com$)/,
            );
          }
          if (["image", "video", "audio"].includes(node.type.name)) {
            expect(String(node.attrs.src)).toMatch(/^\/[a-z0-9/_.-]+$/);
          }
        }
      });

      test("embeds, shows and plays only the vetted media in media.ts", () => {
        for (const node of allNodes(nodeOf(doc))) {
          const name = node.type.name;
          if (
            EMBED_NODES.has(name) ||
            ["image", "video", "audio"].includes(name)
          ) {
            expect({ name, src: node.attrs.src, vetted: true }).toEqual({
              name,
              src: node.attrs.src,
              vetted: SHOWCASE_MEDIA_SRCS.has(String(node.attrs.src)),
            });
          }
        }
      });

      test("anchors every comment to a quote found once, within one block", () => {
        const blocks = textblocks(nodeOf(doc));
        for (const comment of doc.comments ?? []) {
          const total = blocks.reduce(
            (sum, text) => sum + countOccurrences(text, comment.quote),
            0,
          );
          expect({ quote: comment.quote, total }).toEqual({
            quote: comment.quote,
            total: 1,
          });
        }
      });

      test(`stays under ${DOC_BUDGET_BYTES} bytes of Yjs`, () => {
        expect(sizeOf(doc)).toBeLessThan(DOC_BUDGET_BYTES);
      });
    },
  );

  test("bundles every image, video and audio file, each a small download", async () => {
    for (const { src } of Object.values(BUNDLED_MEDIA)) {
      const file = Bun.file(`public${src}`);
      expect({ src, exists: await file.exists() }).toEqual({
        src,
        exists: true,
      });
      expect(file.size).toBeLessThan(MEDIA_FILE_BUDGET_BYTES);
    }
  });

  test("embeds each kind from its own platform, over https", () => {
    const hosts: Record<string, RegExp> = {
      youtube: /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]+$/,
      vimeo: /^https:\/\/vimeo\.com\/\d+$/,
      soundcloud: /^https:\/\/soundcloud\.com\/[\w-]+\/[\w-]+$/,
      spotify: /^https:\/\/open\.spotify\.com\/track\/\w+$/,
      x: /^https:\/\/x\.com\/\w+\/status\/\d+$/,
    };
    for (const { kind, src } of Object.values(EMBEDS)) {
      expect(src).toMatch(hosts[kind]);
    }
  });

  test("has unique, URL-safe slugs", () => {
    const slugs = showcase.docs.map((doc) => doc.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) expect(slug).toMatch(SLUG);
  });

  test("casts people with unique ids and distinct palette colours", () => {
    const ids = showcase.people.map((person) => person.id);
    const colors = showcase.people.map((person) => person.color);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(colors).size).toBe(colors.length);
    for (const color of colors) {
      expect(CARET_COLORS as readonly string[]).toContain(color);
    }
  });

  test("gives every comment and reply a cast author", () => {
    const people = new Set(showcase.people.map((person) => person.id));
    const comments = showcase.docs.flatMap((doc) => doc.comments ?? []);
    expect(comments.some((comment) => comment.resolved)).toBe(true);
    expect(comments.some((comment) => !comment.resolved)).toBe(true);
    expect(comments.some((comment) => comment.replies?.length)).toBe(true);
    for (const comment of comments) {
      expect(people.has(comment.author)).toBe(true);
      expect(comment.body.trim()).not.toBe("");
      for (const reply of comment.replies ?? []) {
        expect(people.has(reply.author)).toBe(true);
        expect(reply.body.trim()).not.toBe("");
      }
    }
  });

  test("resolves every showcase: reference to a document and heading", () => {
    const headings = new Map(
      showcase.docs.map((doc) => [
        doc.slug,
        new Set(headingIdsOf(nodeOf(doc))),
      ]),
    );
    const refs = showcase.docs.flatMap((doc) => showcaseRefs(nodeOf(doc)));
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      const [slug, headingId] = ref
        .slice(SHOWCASE_REF_SCHEME.length)
        .split("#");
      expect({ ref, known: headings.has(slug) }).toEqual({ ref, known: true });
      if (headingId !== undefined) {
        expect({ ref, known: headings.get(slug)?.has(headingId) }).toEqual({
          ref,
          known: true,
        });
      }
    }
  });

  test("links every document from at least one other", () => {
    const linked = new Set(
      showcase.docs.flatMap((doc) =>
        showcaseRefs(nodeOf(doc))
          .map((ref) => ref.slice(SHOWCASE_REF_SCHEME.length).split("#")[0])
          .filter((slug) => slug !== doc.slug),
      ),
    );
    for (const doc of showcase.docs) expect(linked).toContain(doc.slug);
  });

  test("uses every schema node and mark, unless excluded with a reason", () => {
    const nodes = new Set<string>();
    const marks = new Set<string>();
    for (const doc of showcase.docs) {
      for (const node of allNodes(nodeOf(doc))) {
        nodes.add(node.type.name);
        for (const mark of node.marks) marks.add(mark.type.name);
      }
    }
    const missingNodes = Object.keys(schema.nodes).filter(
      (name) => !nodes.has(name) && !(name in SHOWCASE_EXCLUDED_NODES),
    );
    const missingMarks = Object.keys(schema.marks).filter(
      (name) => !marks.has(name) && !(name in SHOWCASE_EXCLUDED_MARKS),
    );
    expect({ missingNodes, missingMarks }).toEqual({
      missingNodes: [],
      missingMarks: [],
    });
    // An exclusion is for a name the schema has and the showcase doesn't use.
    for (const name of Object.keys(SHOWCASE_EXCLUDED_NODES)) {
      expect(schema.nodes[name]).toBeDefined();
      expect(nodes.has(name)).toBe(false);
    }
    for (const name of Object.keys(SHOWCASE_EXCLUDED_MARKS)) {
      expect(schema.marks[name]).toBeDefined();
      expect(marks.has(name)).toBe(false);
    }
  });

  test("shows every feature in the inventory", () => {
    const nodes = showcase.docs.flatMap((doc) => allNodes(nodeOf(doc)));
    const missing = SHOWCASE_FEATURES.filter(
      ({ matches }) => !nodes.some(matches),
    ).map(({ feature }) => feature);
    expect(missing).toEqual([]);
  });

  test(`stays under ${TOTAL_BUDGET_BYTES} bytes of Yjs in total`, () => {
    const total = showcase.docs.reduce((sum, doc) => sum + sizeOf(doc), 0);
    expect(total).toBeLessThan(TOTAL_BUDGET_BYTES);
  });

  test("gives equal JSON on every call, without the clock or randomness", () => {
    const random = spyOn(Math, "random").mockImplementation(() => {
      throw new Error("Math.random");
    });
    const now = spyOn(Date, "now").mockImplementation(() => {
      throw new Error("Date.now");
    });
    try {
      expect(JSON.stringify(buildShowcase())).toBe(
        JSON.stringify(buildShowcase()),
      );
    } finally {
      random.mockRestore();
      now.mockRestore();
    }
  });
});
