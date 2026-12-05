/**
 * P4.5 end to end: one profile shares a document; a second profile joins
 * it through File › Open Link… and a third from a `tinydocy://` link at
 * launch. The join asks first (a native dialog, stubbed here), the joined
 * copy shows the shared text without a seeded title of its own, edits sync
 * both ways, and joining again opens the same document without asking.
 * Against Hocus with `HOCUS_SHARES=on` on `E2E_HOCUS_PORT`.
 */
import { join } from "node:path";

import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { formatShareDeepLink } from "@/lib/sharing/deep-link";
import { parseLinkFragment } from "@/lib/sharing/link";
import {
  createTempDbPath,
  type SpawnedHocus,
  spawnHocusAt,
} from "@/tests/helpers/spawn-hocus";

import {
  firstPage,
  HOCUS_PORT,
  type Launched,
  launch,
  newUserData,
  ROOT,
} from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");
const ENV = {
  TINYDOCY_SHARING: "1",
  TINYDOCY_TEST_SECRETS: "1",
  // Pairs the local test server with the link host (share-endpoint.ts).
  TINYDOCY_SHARE_LINK_HOST: "tiny.docs.plus",
};

const running: Launched[] = [];
let hocus: SpawnedHocus | null = null;

test.beforeAll(async () => {
  hocus = await spawnHocusAt(Number(HOCUS_PORT), {
    HOCUS_SHARES: "on",
    DB_PATH: createTempDbPath(),
  });
});
test.afterAll(async () => {
  await hocus?.stop();
});
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== info.expectedStatus)
    for (const launched of running)
      console.log(launched.stdout.slice(-40).join("\n"));
  for (const launched of running.splice(0))
    if (!launched.hasExited())
      await launched.app.close().catch(() => undefined);
});

async function start(args: string[] = []): Promise<Launched> {
  const launched = await launch({ userData: newUserData(), env: ENV, args });
  running.push(launched);
  return launched;
}

/** Native message boxes answer `response` and are recorded, never shown. */
async function stubPrompts(app: ElectronApplication, response: number) {
  await app.evaluate(({ dialog }, answer) => {
    const seen: string[] = [];
    (globalThis as { __prompts?: string[] }).__prompts = seen;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message: string };
      seen.push(options.message);
      return { response: answer, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, response);
}

const prompts = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as { __prompts?: string[] }).__prompts ?? []);

/** Shares the first window's document with `text` and answers its edit link. */
async function shareText(owner: Launched, text: string): Promise<string> {
  const page = await firstPage(owner.app);
  const editor = page.locator(EDITOR).first();
  await editor.waitFor({ timeout: 60_000 });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(text);
  const consentOpened = owner.app.waitForEvent("window", {
    predicate: (p) => p.url().includes("/consent"),
  });
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const consent = await consentOpened;
  await consent.getByLabel("Your name").fill("Ana Lima");
  await consent.getByRole("button", { name: "Share live" }).click();
  const chip = page.locator(".dk-chip");
  await expect(chip).toHaveText("Live", { timeout: 30_000 });
  await chip.click();
  const popover = page.getByRole("dialog", { name: "Sharing" });
  await popover.getByRole("button", { name: "Copy link" }).click();
  await expect(popover.getByRole("status")).toContainText("Link copied");
  await page.keyboard.press("Escape");
  return owner.app.evaluate(({ clipboard }) => clipboard.readText());
}

async function openLinkFromMenu(app: ElectronApplication) {
  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("openLink")?.click();
  });
}

/** The document's text, without collaborators' caret labels. */
const editorText = (page: Page) =>
  page
    .locator(EDITOR)
    .first()
    .evaluate((node) => {
      const copy = node.cloneNode(true) as HTMLElement;
      for (const caret of copy.querySelectorAll(
        '[class*="collaboration-carets__"]',
      ))
        caret.remove();
      return copy.textContent;
    });

test("Open Link… joins after asking; edits sync both ways; joining again opens the same document", async () => {
  const owner = await start();
  const link = await shareText(owner, "Q4 plan");
  expect(parseLinkFragment(new URL(link).hash.slice(1)).kind).toBe("edit");

  const guest = await start();
  const page = await firstPage(guest.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await stubPrompts(guest.app, 0);

  // A paste that isn't a link is explained, and the dialog stays to fix it.
  await openLinkFromMenu(guest.app);
  const dialog = page.getByRole("dialog", { name: "Open Link" });
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: join(RESULTS, "share-join-dialog-light.png") });
  await dialog.getByRole("textbox").fill("hello");
  await dialog.getByRole("button", { name: "Open" }).click();
  await expect
    .poll(() => prompts(guest.app))
    .toEqual(["TinyDocy can't open this link."]);
  await expect(dialog).toBeVisible();

  await dialog.getByRole("textbox").fill(link);
  await dialog.getByRole("button", { name: "Open" }).click();
  await expect(dialog).toBeHidden();
  expect(await prompts(guest.app)).toEqual([
    "TinyDocy can't open this link.",
    "Join this live document?",
  ]);

  const chip = page.locator(".dk-chip");
  await expect(chip).toHaveText("Live", { timeout: 30_000 });
  await expect.poll(() => editorText(page)).toBe("Q4 plan");
  // The library takes the shared title once the first sync is stored.
  await expect(page).toHaveTitle(/Q4 plan/, { timeout: 15_000 });
  // One title: the editor never wrote an empty one of its own beside it.
  await expect(page.locator(EDITOR).first().locator("h1")).toHaveCount(1);
  await expect(
    page.locator(".dk-sidebar").getByText("Q4 plan").first(),
  ).toBeVisible();
  await page.screenshot({ path: join(RESULTS, "share-join-live-light.png") });

  // Guest → owner.
  await page.locator(EDITOR).first().click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" and Q1");
  const ownerPage = await firstPage(owner.app);
  await expect
    .poll(() => editorText(ownerPage), { timeout: 15_000 })
    .toBe("Q4 plan and Q1");

  // Joining again: the same document, no question.
  const docId = await page.evaluate(async (url) => {
    const bridge = (
      window as unknown as {
        tinydocy: { invoke(c: string, a: unknown): Promise<unknown> };
      }
    ).tinydocy;
    const first = (await bridge.invoke("share.join", { url })) as {
      ok: boolean;
      value: { docId: string };
    };
    const second = (await bridge.invoke("share.join", { url })) as {
      ok: boolean;
      value: { docId: string };
    };
    return first.ok && second.ok && first.value.docId === second.value.docId
      ? first.value.docId
      : null;
  }, link);
  expect(docId).not.toBeNull();
  expect(await prompts(guest.app)).toHaveLength(2);
});

test("a tinydocy:// link from the OS joins too", async () => {
  const owner = await start();
  const link = await shareText(owner, "Read me");
  const url = new URL(link);
  const edit = parseLinkFragment(url.hash.slice(1));
  if (edit.kind !== "edit") throw new Error("not an edit link");
  const deep = formatShareDeepLink({
    server: url.host,
    shareId: url.pathname.split("/").pop() as string,
    role: "edit",
    secret: edit.secret,
  });

  const guest = await start();
  const page = await firstPage(guest.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await stubPrompts(guest.app, 0);
  // What macOS delivers for a clicked link (argv elsewhere: same route).
  await guest.app.evaluate(({ app }, value) => {
    app.emit("open-url", { preventDefault: () => undefined }, value);
  }, deep);
  await expect
    .poll(
      async () => {
        for (const window of guest.app.windows()) {
          if (
            (await window.locator(EDITOR).count()) &&
            (await editorText(window)) === "Read me"
          )
            return true;
        }
        return false;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  expect(await prompts(guest.app)).toEqual(["Join this live document?"]);
});
