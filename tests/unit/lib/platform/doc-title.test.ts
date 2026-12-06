/**
 * The desktop title and snippet (`describeDoc`) and the library's rename
 * (`setTitleText`): the first heading is the only title (details §2.3).
 */
import { describe, expect, test } from "bun:test";

import * as Y from "yjs";

import { describeDoc, setTitleText, titleText } from "@/lib/platform/doc-title";

function heading(text: string, marks?: Record<string, object>): Y.XmlElement {
  const node = new Y.XmlElement("heading");
  node.setAttribute("level", 1 as unknown as string);
  node.setAttribute("data-toc-id", "toc-1");
  const run = new Y.XmlText();
  node.insert(0, [run]);
  run.insert(0, text, marks);
  return node;
}

function paragraph(text: string): Y.XmlElement {
  const node = new Y.XmlElement("paragraph");
  const run = new Y.XmlText();
  node.insert(0, [run]);
  run.insert(0, text);
  return node;
}

function docWith(...blocks: Y.XmlElement[]): Y.Doc {
  const doc = new Y.Doc();
  doc.getXmlFragment("default").insert(0, blocks);
  return doc;
}

describe("describeDoc", () => {
  test("reads the title heading and the text after it", () => {
    const list = new Y.XmlElement("bulletList");
    const item = new Y.XmlElement("listItem");
    item.insert(0, [paragraph("Item   one")]);
    list.insert(0, [item]);
    const doc = docWith(
      heading("Q4  plan"),
      paragraph("Goals for the quarter."),
      list,
    );
    expect(describeDoc(doc)).toEqual({
      title: "Q4 plan",
      snippet: "Goals for the quarter. Item one",
    });
  });

  test("side-by-side texts of one block read as one word (two windows' first typing, #436)", () => {
    const runs = (node: Y.XmlElement, ...parts: string[]) => {
      const texts = parts.map(() => new Y.XmlText());
      node.insert(0, texts);
      for (const [index, text] of texts.entries()) text.insert(0, parts[index]);
      return node;
    };
    const title = new Y.XmlElement("heading");
    title.setAttribute("level", 1 as unknown as string);
    const doc = docWith(
      runs(title, "Ab", "Cd"),
      runs(new Y.XmlElement("paragraph"), "quick", "brown", ""),
    );
    expect(describeDoc(doc)).toEqual({ title: "AbCd", snippet: "quickbrown" });
  });

  test("an empty or headless document has an empty title", () => {
    expect(describeDoc(new Y.Doc())).toEqual({ title: "", snippet: "" });
    expect(describeDoc(docWith(paragraph("Body")))).toEqual({
      title: "",
      snippet: "Body",
    });
  });

  test("caps the title at 200 and the snippet at 300, never splitting a pair", () => {
    const doc = docWith(
      heading(`${"a".repeat(199)}😀tail`),
      paragraph("b".repeat(5000)),
    );
    const { title, snippet } = describeDoc(doc);
    expect(title).toBe("a".repeat(199));
    expect(snippet).toHaveLength(300);
  });
});

describe("setTitleText", () => {
  test("replaces the heading's text and keeps the heading", () => {
    const doc = docWith(heading("Old", { bold: {} }), paragraph("Body"));
    let updates = 0;
    doc.on("update", () => updates++);
    setTitleText(doc, "  New title ");
    const first = doc.getXmlFragment("default").get(0) as Y.XmlElement;
    expect(first.nodeName).toBe("heading");
    expect(first.getAttribute("data-toc-id")).toBe("toc-1");
    expect(titleText(doc)).toBe("New title");
    expect(describeDoc(doc).snippet).toBe("Body");
    expect(updates).toBe(1);
  });

  test("an empty title leaves an empty heading", () => {
    const doc = docWith(heading("Old"), paragraph("Body"));
    setTitleText(doc, "");
    expect(doc.getXmlFragment("default").length).toBe(2);
    expect(titleText(doc)).toBe("");
  });

  test("a document never opened gets a title heading and a paragraph", () => {
    const doc = new Y.Doc();
    setTitleText(doc, "Fresh");
    const blocks = doc.getXmlFragment("default").toArray() as Y.XmlElement[];
    expect(blocks.map((block) => block.nodeName)).toEqual([
      "heading",
      "paragraph",
    ]);
    expect(blocks[0].getAttribute("level")).toBe(1 as unknown as string);
    expect(titleText(doc)).toBe("Fresh");
  });

  test("content without a title heading gets one in front", () => {
    const doc = docWith(paragraph("Body"));
    setTitleText(doc, "Named");
    expect(
      (doc.getXmlFragment("default").toArray() as Y.XmlElement[]).map(
        (block) => block.nodeName,
      ),
    ).toEqual(["heading", "paragraph"]);
    expect(describeDoc(doc)).toEqual({ title: "Named", snippet: "Body" });
  });
});

describe("describeDoc cost", () => {
  test("stops at the snippet cap: later blocks are never read", () => {
    const blocks = Array.from({ length: 2_000 }, (_, at) =>
      paragraph(`Paragraph ${at} with enough words to fill a line.`),
    );
    const doc = docWith(heading("Long"), ...blocks);
    const fragment = doc.getXmlFragment("default");
    // Reading the whole document (toArray or toDelta of every block)
    // would touch this one: the 2,000th paragraph throws if read.
    const last = fragment.get(fragment.length - 1) as Y.XmlElement;
    const run = last.firstChild as Y.XmlText;
    run.toDelta = () => {
      throw new Error("read past the snippet");
    };
    fragment.toArray = () => {
      throw new Error("copied every block");
    };
    expect(describeDoc(doc).snippet.startsWith("Paragraph 0 with")).toBe(true);
  });
});
