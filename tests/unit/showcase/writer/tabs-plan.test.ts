import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { PLAYGROUND_ID } from "@/lib/constants";
import { showcaseHref } from "@/lib/showcase/types";
import { planShowcase, ShowcasePlanError } from "@/lib/showcase/writer/plan";
import { inStoryOrder, syncShowcaseTabs } from "@/lib/showcase/writer/tabs";
import { sanitizeTabs } from "@/lib/tab-api";
import type { Tab } from "@/lib/tab-entry";
import { fixtureShowcase } from "@/tests/unit/showcase/writer/fixture";

const VISITOR_A = "11111111-1111-4111-8111-111111111111";
const VISITOR_B = "22222222-2222-4222-8222-222222222222";
const SHOWCASE = [
  { id: "aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa", title: "One" },
  { id: "bbbbbbbb-bbbb-8bbb-8bbb-bbbbbbbbbbbb", title: "Two" },
  { id: "cccccccc-cccc-8ccc-8ccc-cccccccccccc", title: "Three" },
];
const NOW = 1_800_000_000_000;

/** A tab list holding Playground and two visitors' tabs. */
function visitedList(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap("meta").set("bootstrapped", true);
  doc.getArray<Tab>("tabs").push([
    { id: PLAYGROUND_ID, title: "Playground", createdAt: 0 },
    { id: VISITOR_A, title: "Visitor A", createdAt: 5 },
    { id: VISITOR_B, title: "Visitor B", createdAt: 6 },
  ]);
  return doc;
}

const ids = (doc: Y.Doc) =>
  sanitizeTabs(doc.getArray("tabs").toArray()).map((t) => t.id);
const order = [
  PLAYGROUND_ID,
  ...SHOWCASE.map((t) => t.id),
  VISITOR_A,
  VISITOR_B,
];

describe("showcase tabs", () => {
  it("lists the showcase after Playground, in order, leaving visitors' tabs alone", () => {
    const doc = visitedList();
    const visitorItem = doc.getArray("tabs").get(1);
    const change = syncShowcaseTabs(doc, SHOWCASE, { now: NOW });
    expect(change.added).toEqual(SHOWCASE.map((t) => t.id));
    expect(ids(doc)).toEqual(order);
    // The same entry object: never re-created.
    expect(doc.getArray("tabs").get(4)).toBe(visitorItem);
    expect((doc.getArray("tabs").get(1) as Tab).createdAt).toBe(NOW);
  });

  it("changes nothing on a re-run", () => {
    const doc = visitedList();
    syncShowcaseTabs(doc, SHOWCASE, { now: NOW });
    let updates = 0;
    doc.on("update", () => updates++);
    const change = syncShowcaseTabs(doc, SHOWCASE, { now: NOW + 1 });
    expect(change).toEqual({
      added: [],
      renamed: [],
      reordered: false,
      duplicates: 0,
      bootstrapped: false,
    });
    expect(updates).toBe(0);
  });

  it("re-lists a closed showcase tab in its story place and renames a changed title", () => {
    const doc = visitedList();
    syncShowcaseTabs(doc, SHOWCASE, { now: NOW });
    const tabs = doc.getArray("tabs");
    tabs.delete(2, 1); // A visitor closed "Two".
    const change = syncShowcaseTabs(
      doc,
      SHOWCASE.map((t) =>
        t.id === SHOWCASE[2].id ? { ...t, title: "Three!" } : t,
      ),
      { now: NOW },
    );
    expect(change.added).toEqual([SHOWCASE[1].id]);
    expect(change.renamed).toEqual([SHOWCASE[2].id]);
    expect(ids(doc)).toEqual(order);
    expect((tabs.get(3) as Tab).title).toBe("Three!");
  });

  it("keeps a visitor's move without --reset, and undoes it with --reset", () => {
    const doc = visitedList();
    syncShowcaseTabs(doc, SHOWCASE, { now: NOW });
    const tabs = doc.getArray<Tab>("tabs");
    // A visitor dragged "One" to the end.
    const one = tabs.get(1);
    doc.transact(() => {
      tabs.delete(1, 1);
      tabs.push([one]);
    });
    syncShowcaseTabs(doc, SHOWCASE, { now: NOW });
    expect(ids(doc).at(-1)).toBe(SHOWCASE[0].id);

    const change = syncShowcaseTabs(doc, SHOWCASE, {
      reset: true,
      now: NOW + 9,
    });
    expect(change.reordered).toBe(true);
    expect(ids(doc)).toEqual(order);
    expect(inStoryOrder(tabs.toArray(), SHOWCASE)).toBe(true);
    // Moved entries keep their first listing time.
    expect(tabs.get(1).createdAt).toBe(NOW);
    // Reset again: already in order, nothing to do.
    expect(syncShowcaseTabs(doc, SHOWCASE, { reset: true }).reordered).toBe(
      false,
    );
  });

  it("removes extra copies of a showcase tab, never a visitor's", () => {
    const doc = visitedList();
    syncShowcaseTabs(doc, SHOWCASE, { now: NOW });
    doc.getArray("tabs").push([{ ...SHOWCASE[0], createdAt: 1 }]);
    const change = syncShowcaseTabs(doc, SHOWCASE, { now: NOW });
    expect(change.duplicates).toBe(1);
    expect(doc.getArray("tabs").length).toBe(6);
  });

  it("bootstraps an empty list with Playground first", () => {
    const doc = new Y.Doc();
    const change = syncShowcaseTabs(doc, SHOWCASE, { now: NOW });
    expect(change.bootstrapped).toBe(true);
    expect(doc.getMap("meta").get("bootstrapped")).toBe(true);
    expect(ids(doc)).toEqual([PLAYGROUND_ID, ...SHOWCASE.map((t) => t.id)]);
  });

  it("puts the showcase first when Playground isn't stored", () => {
    const doc = new Y.Doc();
    doc.getMap("meta").set("bootstrapped", true);
    doc.getArray("tabs").push([{ id: VISITOR_A, title: "A", createdAt: 1 }]);
    syncShowcaseTabs(doc, SHOWCASE, { now: NOW });
    expect(ids(doc)).toEqual([
      PLAYGROUND_ID,
      ...SHOWCASE.map((t) => t.id),
      VISITOR_A,
    ]);
  });
});

describe("showcase plan", () => {
  const SITE = "http://127.0.0.1:3999";

  it("plans the fixture: ids, resolved links, converted chips, checked threads", () => {
    const plan = planShowcase(fixtureShowcase(), {
      namespace: "showcase",
      site: SITE,
    });
    expect(plan.docs.map((d) => d.slug)).toEqual([
      "launch-plan",
      "meeting-notes",
      "budget",
    ]);
    const [launch, notes] = plan.docs;
    expect(launch.url).toBe(`${SITE}/?doc=${launch.id}`);
    expect(launch.chips).toBe(2);
    expect(launch.threads).toBe(2);
    expect(launch.replies).toBe(2);
    const json = JSON.stringify(launch.canonical);
    expect(json).not.toContain("showcase:");
    expect(json).not.toContain("docChip");
    expect(json).toContain(`${SITE}/?doc=${notes.id}#`);
    // A second plan is identical: the seed is deterministic.
    expect(
      planShowcase(fixtureShowcase(), {
        namespace: "showcase",
        site: SITE,
      }).docs.map((d) => [d.id, d.canonical]),
    ).toEqual(plan.docs.map((d) => [d.id, d.canonical]));
  });

  it("lists every problem at once", () => {
    const showcase = fixtureShowcase();
    showcase.docs[1].content.content?.push({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "bad",
          marks: [
            { type: "hyperlink", attrs: { href: showcaseHref("missing") } },
          ],
        },
      ],
    });
    showcase.docs[2].title = "Not the heading";
    showcase.docs[0].comments?.push({
      quote: "nowhere",
      author: "maya",
      body: "x",
    });
    try {
      planShowcase(showcase, { namespace: "showcase", site: SITE });
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(ShowcasePlanError);
      const problems = (error as ShowcasePlanError).problems.join("\n");
      expect(problems).toContain('unknown document "missing"');
      expect(problems).toContain("budget: the title heading reads");
      expect(problems).toContain('"nowhere"');
    }
  });

  it("refuses a bad site, namespace or duplicate slug", () => {
    const showcase = fixtureShowcase();
    showcase.docs[1].slug = showcase.docs[0].slug;
    expect(() =>
      planShowcase(showcase, { namespace: "Bad Name", site: "ftp://x" }),
    ).toThrow(/not an http\(s\) origin[\s\S]*namespace[\s\S]*used twice/);
  });
});
