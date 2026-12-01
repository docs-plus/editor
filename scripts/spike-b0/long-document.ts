/**
 * Spike B0's long documents (offline data-model revision §5.3): Yjs state
 * of a target size with T20's density at every size. `long-8m` is 5,000
 * headings, 2,000 links and 300 comment threads, so each MiB carries 625
 * headings, 250 links and 37.5 threads.
 *
 * Built on the real editor schema the way the editor stores a document:
 * every heading has a `data-toc-id`, links are `hyperlink` marks to
 * `tinydocy:` targets (another document's heading, or one in this
 * document), sections mix paragraphs with marks, lists, quotes and code,
 * and threads live in the `comments` root with item-based anchors
 * (comments design §4.1). Seeded, so a size replays byte for byte.
 */
import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import {
  anchorKey,
  COMMENTS_ROOT,
  messageKey,
  threadKey,
} from "@/lib/comments/model";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";
import { seededYDoc } from "@/scripts/fixtures/documents";
import { createRng, type Rng } from "@/scripts/fixtures/rng";
import { getEditorSchema } from "@/tests/helpers/editor-schema";

export const MIB = 1024 * 1024;
/** The desktop per-document cap (D-O3, `DOC_CAP_BYTES`). */
export const DOC_CAP_BYTES = 32 * MIB;

/**
 * The state size B0 aims for at `mib`: the size itself, except at the cap,
 * where it aims 4% under so the ±3% build stays below it (T20b's "at the
 * cap"). The real size is always reported.
 */
export function targetBytes(mib: number): number {
  return Math.min(mib * MIB, Math.floor(DOC_CAP_BYTES * 0.96));
}
/** T20's `long-8m` density, per MiB of state. */
export const PER_MIB = { headings: 625, links: 250, threads: 37.5 };

const WORDS =
  "the plan review section budget draft notes team launch metric quarter scope risk design storage index library offline folder heading link thread comment editor typing cursor paragraph change version export import backup".split(
    " ",
  );

function sentence(rng: Rng, words: number): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(rng.pick(WORDS));
  const text = out.join(" ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

function text(value: string, marks?: JSONContent["marks"]): JSONContent {
  return marks
    ? { type: "text", text: value, marks }
    : { type: "text", text: value };
}

/** A paragraph of about `chars` characters, some of it bold or italic. */
function paragraph(rng: Rng, chars: number, link: string | null): JSONContent {
  const content: JSONContent[] = [];
  let length = 0;
  while (length < chars) {
    const s = `${sentence(rng, rng.int(8, 16))} `;
    const roll = rng.next();
    content.push(
      roll < 0.08
        ? text(s, [{ type: "bold" }])
        : roll < 0.14
          ? text(s, [{ type: "italic" }])
          : text(s),
    );
    length += s.length;
  }
  if (link)
    content.push(
      text("see the linked section", [
        { type: "hyperlink", attrs: { href: link } },
      ]),
      text(". "),
    );
  return { type: "paragraph", content };
}

type Plan = { sections: number; links: number; threads: number };

function buildJson(rng: Rng, plan: Plan, tocIds: string[]): JSONContent {
  const content: JSONContent[] = [
    {
      type: "heading",
      attrs: { level: 1, "data-toc-id": rng.uuid() },
      content: [text(`Long document, ${plan.sections} sections`)],
    },
  ];
  // Spread the links evenly over the sections.
  const linkEvery = plan.links > 0 ? plan.sections / plan.links : Infinity;
  let nextLink = 0;
  for (let i = 0; i < plan.sections; i++) {
    tocIds.push(rng.uuid());
    content.push({
      type: "heading",
      attrs: { level: [2, 2, 3, 3, 4][i % 5], "data-toc-id": tocIds[i] },
      content: [text(`${sentence(rng, 3).slice(0, -1)} ${i + 1}`)],
    });
    let link: string | null = null;
    if (i >= nextLink) {
      nextLink += linkEvery;
      link =
        rng.next() < 0.75
          ? `tinydocy:doc/${rng.hex(16)}#${rng.uuid()}`
          : `tinydocy:here#${tocIds[rng.int(0, i)]}`;
    }
    content.push(paragraph(rng, 520, link), paragraph(rng, 380, null));
    if (i % 5 === 1)
      content.push({
        type: "bulletList",
        content: [0, 1, 2].map(() => ({
          type: "listItem",
          content: [paragraph(rng, 60, null)],
        })),
      });
    if (i % 9 === 4)
      content.push({
        type: "codeBlock",
        attrs: { language: "ts" },
        content: [
          text(`const value${i} = compute(${i}); // ${sentence(rng, 4)}`),
        ],
      });
    if (i % 13 === 7)
      content.push({
        type: "blockquote",
        content: [paragraph(rng, 120, null)],
      });
  }
  return { type: "doc", content };
}

/** Item-based anchors on paragraph texts, spread over the document. */
function addThreads(doc: Y.Doc, rng: Rng, count: number): void {
  const fragment = doc.getXmlFragment(EDITOR_FRAGMENT_NAME);
  const texts: Y.XmlText[] = [];
  for (const node of fragment.toArray())
    if (node instanceof Y.XmlElement && node.nodeName === "paragraph") {
      const first = node.get(0);
      if (first instanceof Y.XmlText && first.length > 40) texts.push(first);
    }
  const root = doc.getMap(COMMENTS_ROOT);
  const id = () =>
    rng
      .hex(17)
      .replace(/[^a-z0-9]/g, "a")
      .slice(0, 22)
      .padEnd(22, "A");
  const author = { id: "B0".padEnd(22, "x"), n: "B0", k: "#958DF1" };
  doc.transact(() => {
    for (let i = 0; i < count && texts.length > 0; i++) {
      const target = texts[Math.floor((i * texts.length) / count)];
      const tid = id();
      const at = (index: number) =>
        Y.encodeRelativePosition(
          Y.createRelativePositionFromTypeIndex(target, index),
        );
      const c = Date.UTC(2026, 10, 1) + i * 60_000;
      root.set(threadKey(tid), {
        v: 1,
        q: target.toString().slice(4, 30),
        c,
        au: author,
      });
      root.set(anchorKey(tid), { s: at(4), e: at(30) });
      root.set(messageKey(tid, tid), { au: author, b: sentence(rng, 12), c });
    }
  });
}

export type LongDocument = {
  state: Uint8Array;
  headings: number;
  links: number;
  threads: number;
  /** Top-level blocks, title included. */
  blocks: number;
};

function build(rng: Rng, plan: Plan): LongDocument {
  const doc = seededYDoc(rng);
  const tocIds: string[] = [];
  const json = buildJson(rng, plan, tocIds);
  prosemirrorJSONToYXmlFragment(
    getEditorSchema(),
    json,
    doc.getXmlFragment(EDITOR_FRAGMENT_NAME),
  );
  addThreads(doc, rng, plan.threads);
  const state = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return {
    state,
    headings: plan.sections + 1,
    links: plan.links,
    threads: plan.threads,
    blocks: json.content?.length ?? 0,
  };
}

function planFor(sections: number): Plan {
  const perHeading = (n: number) =>
    Math.round((sections * n) / PER_MIB.headings);
  return {
    sections,
    links: perHeading(PER_MIB.links),
    threads: perHeading(PER_MIB.threads),
  };
}

/**
 * A long document within 3% of `targetBytes` of state. The section count
 * is estimated from a sample, then corrected (each build is measured).
 */
export function generateLongDocument(
  targetBytes: number,
  seed = 42,
): LongDocument {
  const sample = build(createRng(seed), planFor(200));
  let sections = Math.max(
    1,
    Math.round((200 * targetBytes) / sample.state.byteLength),
  );
  for (let round = 0; ; round++) {
    const result = build(createRng(seed), planFor(sections));
    const ratio = targetBytes / result.state.byteLength;
    if (Math.abs(1 - ratio) <= 0.03 || round === 3) return result;
    sections = Math.max(1, Math.round(sections * ratio));
  }
}
