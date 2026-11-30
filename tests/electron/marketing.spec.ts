/**
 * Marketing screenshots for `/download` (brand design §3.4, §4.7, B8). Not
 * a test: it runs only with `CAPTURE_MARKETING=1`, through
 * `bun scripts/capture-marketing.ts`, and writes PNG masters to
 * `app/download/_media/` so the shots can be regenerated each minor
 * release. Elsewhere (the electron CI job) it is skipped.
 *
 * Real UI only, with fictional sample documents; frameless crops (the
 * per-OS hero with its native frame is the owner's, shot 1). Every shot is
 * taken in light and in dark. Shots 3 (first-run sheet, OB1) and 6 (share
 * dialog, the Live milestone) wait for their features.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { MARKETING_SHOTS } from "../../app/download/_media/shots";
import { firstPage, type Launched, launch, ROOT } from "./helpers";

const CAPTURE = process.env.CAPTURE_MARKETING === "1";
const OUT = join(ROOT, "app/download/_media");
const EDITOR = '.tiptap[contenteditable="true"]';

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

const tree = (page: Page) => page.getByRole("tree", { name: "Library" });
const titleHeading = (page: Page) => page.locator(`${EDITOR} h1`).first();

function invoke(page: Page, channel: string, args: unknown) {
  return page.evaluate(
    async ([name, request]) => {
      const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
      const answer = await t.invoke(name as string, request);
      if (!answer.ok) throw new Error(`${name}: ${answer.error?.code}`);
      return answer.value;
    },
    [channel, args] as const,
  );
}

async function setSize(launched: Launched, width: number, height: number) {
  await launched.app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setMinimumSize(320, 400);
      window.setContentSize(size.width, size.height);
    },
    { width, height },
  );
}

/** Types a document: the title, then `## ` headings and paragraphs. */
async function writeDocument(page: Page, lines: readonly string[]) {
  const [title, ...rest] = lines;
  await titleHeading(page).click();
  await page.keyboard.type(title ?? "");
  for (const line of rest) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(line);
  }
}

const TRIP_PLAN = [
  "Trip plan",
  "## Getting there",
  "Train to Lisbon on Friday morning, back on Monday evening.",
  "## Where we stay",
  "A small flat in Alfama, three nights. Keys from the café downstairs.",
  "## Day by day",
  "### Friday",
  "Tram 28 up to the castle, dinner by the river.",
  "### Saturday",
  "Belém in the morning, pastries, then the tile museum.",
  "## Packing",
  "Light jacket, walking shoes, the good camera.",
] as const;

const GARDEN_NOTES = [
  "Garden notes",
  "## Spring",
  "Sow peas and lettuce in March; tomatoes indoors until May.",
  "## Watering",
  "Every second evening once it's warm.",
] as const;

const READING_LIST = [
  "Reading list",
  "## Now",
  "A novel for the train, and the garden book from the library.",
] as const;

async function shot(page: Page, id: string, scheme: "light" | "dark") {
  mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, `${id}-${scheme}.png`) });
}

test.skip(
  !CAPTURE,
  "Marketing capture: run `bun scripts/capture-marketing.ts`",
);

for (const scheme of ["light", "dark"] as const) {
  test(`capture the /download screenshots (${scheme})`, async () => {
    test.setTimeout(300_000);
    current = await launch({ args: ["--force-device-scale-factor=2"] });
    const launched = current;
    const page = await firstPage(launched.app);
    await setSize(launched, 1280, 800);
    await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
    await invoke(page, "prefs.set", { appearance: scheme });

    // The sample library: a folder, two tags, three documents.
    await writeDocument(page, TRIP_PLAN);
    await expect(
      tree(page).getByRole("treeitem", { name: /Trip plan/ }),
    ).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("ControlOrMeta+n");
    await expect(titleHeading(page)).toHaveText("", { timeout: 15_000 });
    await writeDocument(page, GARDEN_NOTES);
    await expect(
      tree(page).getByRole("treeitem", { name: /Garden notes/ }),
    ).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("ControlOrMeta+n");
    await expect(titleHeading(page)).toHaveText("", { timeout: 15_000 });
    await writeDocument(page, READING_LIST);
    await expect(
      tree(page).getByRole("treeitem", { name: /Reading list/ }),
    ).toBeVisible({ timeout: 15_000 });
    const sidebar = (await invoke(page, "index.sidebar", {})) as {
      docs?: { id: string; title: string }[];
    };
    const idOf = (title: string) =>
      sidebar.docs?.find((doc) => doc.title === title)?.id ?? "";
    const travel = crypto.randomUUID();
    const home = crypto.randomUUID();
    await invoke(page, "index.createTag", { id: travel, name: "Travel" });
    await invoke(page, "index.createTag", { id: home, name: "Home" });
    for (const [title, tag] of [
      ["Trip plan", travel],
      ["Garden notes", home],
      ["Reading list", home],
    ] as const)
      await invoke(page, "index.addTag", { docId: idOf(title), tagId: tag });
    const tags = page.getByRole("button", { name: "Tags", exact: true });
    if ((await tags.getAttribute("aria-expanded")) === "false")
      await tags.click();
    await expect(page.getByRole("list", { name: "Tags" })).toBeVisible();

    // Back to the trip plan: the library and the document with its outline.
    await tree(page)
      .getByRole("treeitem", { name: /Trip plan/ })
      .click();
    await expect(titleHeading(page)).toHaveText("Trip plan", {
      timeout: 15_000,
    });
    // Reopening offers "Continue where you left off" a moment later;
    // dismiss it, as a person would, so the shot shows the document.
    const chip = page.getByRole("group", {
      name: "Continue where you left off",
    });
    if (
      await chip.waitFor({ timeout: 3_000 }).then(
        () => true,
        () => false,
      )
    )
      await chip.getByRole("button", { name: "Dismiss" }).click();
    await expect(chip).toBeHidden();
    await page.mouse.move(0, 0);
    await shot(page, "library-document", scheme);

    // Shot 2: a folded section, from the outline row's fold toggle.
    const outline = page.getByRole("navigation", { name: "Document outline" });
    const row = outline
      .getByRole("treeitem")
      .filter({ has: page.getByRole("button", { name: "Day by day" }) })
      .first();
    await row.hover();
    await row.getByRole("button", { name: "Collapse section" }).click();
    await expect(
      page.locator(`${EDITOR} h2`, { hasText: "Day by day" }),
    ).toHaveClass(/heading-section-folded/);
    await page.mouse.move(0, 0);
    await shot(page, "outline-fold", scheme);

    // Shot 5: Quick Open, with the tags in the sidebar.
    await titleHeading(page).click();
    await page.keyboard.press("ControlOrMeta+o");
    const search = page.getByRole("combobox", { name: "Quick Open" });
    await expect(search).toBeFocused();
    await page.keyboard.type("gar");
    await expect(
      page.getByRole("option", { name: /^Garden notes/ }),
    ).toBeVisible();
    await shot(page, "quick-open", scheme);
    await page.keyboard.press("Escape");

    // Shot 4: Settings › Page.
    const opened = launched.app.waitForEvent("window", {
      predicate: (candidate) => candidate.url().includes("/settings"),
    });
    await launched.app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById("settings.open")?.click();
    });
    const settings = await opened;
    await settings.getByRole("tablist", { name: "Settings" }).waitFor();
    await settings.getByRole("tab", { name: "Page" }).click();
    await shot(settings, "settings-page", scheme);
  });
}

test("the shot list names every file it writes", () => {
  test.skip(!CAPTURE);
  expect(MARKETING_SHOTS.map((s) => s.id)).toEqual([
    "library-document",
    "outline-fold",
    "quick-open",
    "settings-page",
  ]);
});
