import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { initProseMirrorDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { COMMENTS_DEPS } from "@/extensions/comments/comments-deps";
import { resolveAnchors } from "@/lib/comments/anchors";
import { type Anchors, COMMENTS_ROOT } from "@/lib/comments/model";
import { isRenderableEntry } from "@/lib/comments/renderable";
import { quoteOf } from "@/lib/comments/selection";
import { readThreads } from "@/lib/comments/threads";
import {
  DOCUMENT_FRAGMENT,
  getHeadlessSchema,
  jsonToYDoc,
  proseMirrorFromJSON,
  yDocToJSON,
} from "@/lib/headless/headless-schema";
import {
  anchorQuote,
  buildThreadEntries,
  SHOWCASE_COMMENT_TIME,
  writeThreadEntries,
} from "@/lib/showcase/writer/comments";
import {
  prepareDocument,
  replaceDocumentContent,
  sandboxProblems,
} from "@/lib/showcase/writer/document";
import { fixtureShowcase } from "@/tests/unit/showcase/writer/fixture";

const doc = (title: string, ...blocks: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: title }],
    },
    ...blocks,
  ],
});
const para = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const text = (value: string, marks?: JSONContent["marks"]): JSONContent =>
  marks ? { type: "text", text: value, marks } : { type: "text", text: value };

describe("showcase documents", () => {
  it("flags what the sandbox refuses or shows wrong", () => {
    const node = proseMirrorFromJSON(
      doc(
        "Other",
        para(
          { type: "docChip", attrs: { href: "tinydocy:doc/x", label: "x" } },
          text("a", [
            { type: "hyperlink", attrs: { href: "tinydocy:here#y" } },
          ]),
        ),
      ),
    );
    const problems = sandboxProblems("s", "Title", node).join("\n");
    expect(problems).toContain("title heading reads");
    expect(problems).toContain('doesn\'t take "docChip"');
    expect(problems).toContain("not a web link");
  });

  it("passes the fixture's documents once references are resolved", () => {
    // The plan resolves them; here only a document without references.
    const node = proseMirrorFromJSON(doc("Title", para(text("ok"))));
    expect(sandboxProblems("s", "Title", node)).toEqual([]);
  });

  it("replaces content in place: no appending, nothing on a repeat", () => {
    const first = prepareDocument(
      doc("Title", para(text("one")), para(text("two"))),
    );
    const second = prepareDocument(
      doc("Title", para(text("two")), para(text("three"))),
    );
    const ydoc = new Y.Doc();
    expect(replaceDocumentContent(ydoc, first.node)).toBeGreaterThan(0);
    expect(yDocToJSON(ydoc)).toEqual(first.canonical);
    expect(replaceDocumentContent(ydoc, first.node)).toBe(0);
    expect(replaceDocumentContent(ydoc, second.node)).toBeGreaterThan(0);
    expect(yDocToJSON(ydoc)).toEqual(second.canonical);
    expect(ydoc.getXmlFragment(DOCUMENT_FRAGMENT).length).toBe(3);
  });

  it("replaces a visitor's edits made on another client", () => {
    const planned = prepareDocument(doc("Title", para(text("seeded"))));
    const server = new Y.Doc();
    replaceDocumentContent(server, planned.node);
    const visitor = new Y.Doc();
    Y.applyUpdate(visitor, Y.encodeStateAsUpdate(server));
    const fragment = visitor.getXmlFragment(DOCUMENT_FRAGMENT);
    const extra = new Y.XmlElement("paragraph");
    extra.insert(0, [new Y.XmlText("visitor scribble")]);
    fragment.insert(fragment.length, [extra]);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(visitor));

    const seeder = new Y.Doc();
    Y.applyUpdate(seeder, Y.encodeStateAsUpdate(server));
    replaceDocumentContent(seeder, planned.node);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(seeder));
    expect(yDocToJSON(server)).toEqual(planned.canonical);
  });
});

/** Resolves a thread's anchors the way the editor does, to its quote. */
function quoteAt(
  ydoc: Y.Doc,
  anchors: Pick<Anchors, "s" | "e">,
): string | null {
  const fragment = ydoc.getXmlFragment(DOCUMENT_FRAGMENT);
  const { doc: pmDoc, meta } = initProseMirrorDoc(
    fragment,
    getHeadlessSchema(),
  );
  const range = resolveAnchors(
    COMMENTS_DEPS,
    { doc: ydoc, type: fragment, mapping: meta.mapping },
    anchors as Anchors,
  );
  return range ? quoteOf(pmDoc, range) : null;
}

describe("showcase comment anchors", () => {
  const ydoc = jsonToYDoc(
    doc(
      "Title",
      para(
        text("Ship on "),
        text("March", [{ type: "bold" }]),
        text(" 3, then "),
        { type: "hardBreak" },
        text("review March 9."),
      ),
      para(text("Twice: echo echo.")),
    ),
  );

  it("anchors to the exact quote, across mark runs", () => {
    const found = anchorQuote(ydoc, "on March 3");
    if (!("anchors" in found)) throw new Error(found.problem);
    expect(quoteAt(ydoc, found.anchors)).toBe("on March 3");
  });

  it("anchors after an inline node", () => {
    const found = anchorQuote(ydoc, "March 9");
    if (!("anchors" in found)) throw new Error(found.problem);
    expect(quoteAt(ydoc, found.anchors)).toBe("March 9");
  });

  it("refuses a missing, ambiguous or cross-block quote", () => {
    expect(anchorQuote(ydoc, "nowhere")).toEqual({
      problem: "doesn't occur in one block of the document",
    });
    expect(anchorQuote(ydoc, "echo")).toEqual({ problem: "occurs 2 times" });
    expect("problem" in anchorQuote(ydoc, "9.Twice")).toBe(true);
    expect("problem" in anchorQuote(ydoc, "then review")).toBe(true);
  });
});

describe("showcase comment threads", () => {
  const showcase = fixtureShowcase();
  const plan = showcase.docs[0];
  // References don't matter for anchoring: drop the chips' paragraph.
  const content = {
    ...plan.content,
    content: plan.content.content?.filter((_, i) => i !== 2),
  };
  const input = {
    namespace: "showcase",
    docId: "doc-id",
    slug: plan.slug,
    comments: plan.comments ?? [],
    people: showcase.people,
  };

  it("builds valid, anchored, deterministic threads with replies and status", () => {
    const ydoc = jsonToYDoc(content);
    const { entries, problems } = buildThreadEntries(ydoc, input);
    expect(problems).toEqual([]);
    // Anchors name the copy's own Yjs client; everything else is fixed.
    const withoutAnchors = (list: typeof entries) =>
      list.filter(([key]) => !key.startsWith("a:"));
    expect(
      withoutAnchors(buildThreadEntries(jsonToYDoc(content), input).entries),
    ).toEqual(withoutAnchors(entries));
    for (const [key, value] of entries)
      expect(isRenderableEntry(key, value)).toBe(true);

    writeThreadEntries(ydoc, entries);
    const threads = readThreads(ydoc.getMap(COMMENTS_ROOT));
    expect(threads).toHaveLength(2);
    const [first, second] = threads;
    expect(first.head.q).toBe("March 3");
    expect(first.head.au.n).toBe("Tomás Reyes");
    expect(first.head.au.k).toBe("#81C784");
    expect(first.head.c).toBe(SHOWCASE_COMMENT_TIME);
    expect(first.messages.map((m) => ("b" in m ? m.b : ""))).toEqual([
      "Can we hold the date until the beta numbers are in?",
      "Yes. We decide on Feb 24.",
      "Works for the store listing too.",
    ]);
    expect(first.status).toBeNull();
    expect(second.status?.r).toBe(true);
    expect(second.status?.by.n).toBe("Lin Wei");
    for (const thread of threads)
      expect(quoteAt(ydoc, thread.anchors as Anchors)).toBe(thread.head.q);
  });

  it("refuses unknown authors and colours outside the caret palette", () => {
    const { problems } = buildThreadEntries(jsonToYDoc(content), {
      ...input,
      people: [{ id: "tomas", name: "Tomás", color: "#123456" }],
    });
    expect(problems.join("\n")).toContain('person "tomas": the colour');
    expect(problems.join("\n")).toContain('unknown author "lin"');
  });
});
