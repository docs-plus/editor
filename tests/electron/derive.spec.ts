/**
 * The derive queue in the packaged app (LK4a, offline data-model revision
 * §4.3, D-O2): documents an import or a restore left with content and no
 * derived rows, which no editor ever opens, get their title, headings and
 * Linked from rows from the library window's Web Worker, through
 * `derive.next` and `derive.put` (main → storage worker).
 *
 * The library is seeded headlessly before launch, with the storage engine
 * on `bun:sqlite`, the way `derive-queue-t22.test.ts` seeds it: rows in
 * `updates`, `derived_seq` NULL, an empty title. The app only ever reads
 * them through the queue.
 */
import { expect, test } from "@playwright/test";

import {
  createRng,
  docLink,
  headingOf,
  openUserLibrary,
  type StaleDoc,
  seedStale,
  text,
} from "@/tests/helpers/stale-library";
import { rawDb } from "@/tests/helpers/storage-repair";

import {
  diagnostics,
  firstPage,
  type Launched,
  launch,
  newUserData,
} from "./helpers";

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

const TRIPS = 4;

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

/**
 * A field guide and `TRIPS` trip logs, each with a "Camp N checklist"
 * section linking to the guide.
 */
function fieldTrips(): StaleDoc[] {
  const rng = createRng(4);
  const guide = rng.hex32();
  return [
    {
      id: crypto.randomUUID(),
      key: guide,
      json: {
        type: "doc",
        content: [
          headingOf(rng, 1, "Field guide"),
          headingOf(rng, 2, "Knots worth knowing"),
          { type: "paragraph", content: [text("Bowline, clove hitch.")] },
        ],
      },
    },
    ...Array.from({ length: TRIPS }, (_, i) => ({
      id: crypto.randomUUID(),
      key: rng.hex32(),
      json: {
        type: "doc",
        content: [
          headingOf(rng, 1, `Trip log ${i + 1}`),
          headingOf(rng, 2, `Camp ${i + 1} checklist`),
          {
            type: "paragraph",
            content: [
              text("Pack what "),
              text("the guide", docLink(guide)),
              text(" says."),
            ],
          },
        ],
      },
    })),
  ];
}

test("never-opened documents get titles, headings and Linked from", async () => {
  const userData = newUserData();
  const docs = fieldTrips();
  const ids = docs.map((doc) => doc.id);
  const guideKey = docs[0]?.key as string;
  const before = openUserLibrary(userData);
  seedStale(before, docs);
  expect(before.backlinks(guideKey)).toHaveLength(0);
  before.shutdown();

  current = await launch({ userData });
  const page = await firstPage(current.app);
  const files = page.getByRole("navigation", { name: "Files" });
  await expect(files).toBeVisible({ timeout: 60_000 });

  // Titles come from the content, through the queue, into the tree.
  const tree = page.getByRole("tree", { name: "Library" });
  for (const title of ["Field guide", "Trip log 1", `Trip log ${TRIPS}`])
    await expect(tree.getByRole("treeitem", { name: title })).toBeVisible({
      timeout: 30_000,
    });

  // Headings reach `doc_headings` (`index.searchHeadings`, a prefix search).
  const headings = await page.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("index.searchHeadings", {
      query: "camp",
    });
    if (!answer.ok) throw new Error(answer.error?.code);
    return answer.value as { docId: string; tocId: string; text: string }[];
  });
  expect(headings.map((h) => h.text).sort()).toEqual(
    Array.from({ length: TRIPS }, (_, i) => `Camp ${i + 1} checklist`),
  );
  // The link card names a closed document's heading from the same rows
  // (Q10), with no document load.
  const camp = headings.find((h) => h.text === "Camp 2 checklist");
  const peek = await page.evaluate(async (target) => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const answer = await t.invoke("index.linkPeek", {
      id: target?.docId,
      tocId: target?.tocId,
    });
    if (!answer.ok) throw new Error(answer.error?.code);
    return answer.value;
  }, camp);
  expect(peek).toMatchObject({ heading: "Camp 2 checklist" });
  // Quick Open finds a document by the title the queue derived.
  await page.keyboard.press("ControlOrMeta+o");
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.keyboard.type("trip log 2");
  await expect(page.getByRole("option", { name: /^Trip log 2/ })).toBeVisible();
  await page.keyboard.press("Escape");

  // SEC-003: main forwards derive.put only for a document it handed this
  // window (each was written once, which spends the hand-out) or one the
  // window holds. A renderer can't write rows for any other document.
  const refused = await page.evaluate(async (docId) => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    return t.invoke("derive.put", {
      docId,
      atSeq: 1,
      rows: { links: [], headings: [], title: "Forged", snippet: "" },
    });
  }, ids[0]);
  expect(refused).toEqual({
    ok: false,
    error: { code: "forbidden", retryable: false },
  });
  const events = await diagnostics(current.app);
  expect(
    events.filter(
      (e) => e.event === "derive_refused" && e.reason === "not_granted",
    ),
  ).toHaveLength(1);
  await expect(tree.getByRole("treeitem", { name: "Forged" })).toHaveCount(0);

  // Linked from in the guide's page card (LK4), from the queue's rows: the
  // guide was never opened, and neither was any trip log. A row opens its
  // source at the section the link sits in.
  await page.keyboard.press("ControlOrMeta+o");
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.keyboard.type("field guide");
  await expect(
    page.getByRole("option", { name: /^Field guide/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const linkedFrom = page.getByRole("region", { name: /^Linked from/ });
  await expect(linkedFrom).toHaveAccessibleName(
    `Linked from ${TRIPS} documents`,
    { timeout: 30_000 },
  );
  // Inside the page card, after the document's last block.
  expect(
    await page.evaluate(() => {
      const card = document.querySelector(".document-editor-content");
      const kids = [...(card?.children ?? [])];
      const editor = kids.findIndex((kid) => kid.matches(".ProseMirror"));
      const section = kids.findIndex((kid) => kid.matches(".linked-from"));
      return editor >= 0 && section === kids.length - 1 && editor < section;
    }),
  ).toBe(true);
  const toggle = linkedFrom.getByRole("button", { name: /^Linked from/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  // ⋯ › Word count names the count and links to the section; following
  // it expands the section and focuses its first row (LK4).
  const more = page
    .locator('[role="toolbar"][data-variant="fixed"]')
    .getByRole("button", { name: "More formatting" });
  const moreMenu = page.getByRole("menu", { name: "More formatting" });
  await more.click();
  await moreMenu.getByRole("menuitem", { name: "Word count" }).click();
  const wordCount = page.getByRole("dialog", { name: "Word count" });
  const countLink = wordCount.getByRole("link", {
    name: `Linked from ${TRIPS} documents`,
  });
  await countLink.click();
  await expect(wordCount).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(linkedFrom.locator(".linked-from-row").first()).toBeFocused();

  // ⋯ › Links to This Document does the same from a collapsed section.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.locator(".dk-doc .ProseMirror").first().focus();
  await more.click();
  await moreMenu
    .getByRole("menuitem", { name: "Links to This Document" })
    .click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(linkedFrom.locator(".linked-from-row").first()).toBeFocused();

  const row = linkedFrom.getByRole("link", { name: /Trip log 2/ });
  await expect(row).toContainText("Camp 2 checklist");
  await row.click();
  await expect(
    page.locator(`.dk-doc[data-document-id="${ids[2]}"]`),
  ).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const node = window.getSelection()?.anchorNode ?? null;
        const el = node instanceof Element ? node : node?.parentElement;
        return el?.closest("h2")?.textContent ?? null;
      }),
    )
    .toBe("Camp 2 checklist");

  await current.app.close();
  await current.exited;

  // Linked from, as the storage engine reads it: every trip log links to
  // the guide, and nothing is left stale.
  const after = openUserLibrary(userData);
  try {
    const sources = after
      .backlinks(guideKey)
      .map((row) => String(row.src_doc_id))
      .sort();
    expect(sources).toEqual(ids.slice(1).sort());
    const stale = rawDb(after)
      .prepare(
        `SELECT COUNT(*) AS n FROM docs
          WHERE derived_seq IS NOT head_seq AND id IN (${ids.map(() => "?").join()})`,
      )
      .get(...ids) as { n: number };
    expect(Number(stale.n)).toBe(0);
  } finally {
    after.shutdown();
  }
});

test("refusals reach the renderer with their codes", async () => {
  // A library from a newer build opens read-only (`library_too_new`).
  const userData = newUserData();
  const [doc] = fieldTrips();
  if (!doc) throw new Error("no document");
  const before = openUserLibrary(userData);
  seedStale(before, [doc]);
  rawDb(before)
    .prepare("UPDATE meta SET value = '999' WHERE key = 'format_version'")
    .run();
  before.shutdown();

  current = await launch({ userData });
  const page = await firstPage(current.app);
  await page.waitForFunction(() => "tinydocy" in window, null, {
    timeout: 60_000,
  });
  const answers = await page.evaluate(async (docId) => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const rows = { links: [], headings: [], title: "x", snippet: "" };
    const bad = {
      ...rows,
      headings: [{ ord: 0, toc_id: "t", level: 9, text: "" }],
    };
    // A read-only library hands nothing out.
    const next = await t.invoke("derive.next", { skip: [] });
    // Rows for a document the window neither was handed nor holds are
    // refused on the id, before their shape is read (SEC-003).
    const forged = await t.invoke("derive.put", { docId, atSeq: 1, rows: bad });
    // A document this window holds may get rows: main's guard checks their
    // shape, and storage refuses the write.
    const open = await t.invoke("doc.open", { docId });
    const shape = await t.invoke("derive.put", { docId, atSeq: 1, rows: bad });
    const write = await t.invoke("derive.put", { docId, atSeq: 1, rows });
    return { next, forged, shape, open: open.ok, write };
  }, doc.id);
  expect(answers.next).toEqual({ ok: true, value: null });
  expect(answers.forged).toEqual({
    ok: false,
    error: { code: "forbidden", retryable: false },
  });
  expect(answers.shape).toEqual({
    ok: false,
    error: { code: "invalid_argument", retryable: false },
  });
  expect(answers.open).toBe(true);
  expect(answers.write).toEqual({
    ok: false,
    error: { code: "library_too_new", retryable: false },
  });
});
