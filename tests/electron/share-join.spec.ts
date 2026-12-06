/**
 * P4.5 end to end: one profile shares a document; a second profile joins
 * it through File › Open Link… and a third from a `tinydocy://` link at
 * launch. The join asks first (a native dialog, stubbed here), the joined
 * copy shows the shared text without a seeded title of its own, edits sync
 * both ways, and joining again opens the same document without asking.
 * Against Hocus with `HOCUS_SHARES=on` on `E2E_HOCUS_PORT`.
 *
 * The first sync is held (`__tinydocyJoinHold`, a test-build hook in main)
 * so the window shows its first-sync skeleton on every run, not only on a
 * slow runner: its banner says why, and Cancel joining leaves the share
 * and returns to the library (#440).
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

/**
 * Holds every never-synced join's first dial in main until the returned
 * release runs (`joinSyncHold` in `desktop/main/test-hooks.ts`).
 */
async function holdFirstSync(app: ElectronApplication) {
  await app.evaluate(() => {
    const scope = globalThis as {
      __tinydocyJoinHold?: Promise<void>;
      __releaseJoin?: () => void;
    };
    scope.__tinydocyJoinHold = new Promise<void>((resolve) => {
      scope.__releaseJoin = resolve;
    });
  });
  return () =>
    app.evaluate(() => {
      const scope = globalThis as {
        __tinydocyJoinHold?: Promise<void>;
        __releaseJoin?: () => void;
      };
      scope.__releaseJoin?.();
      scope.__tinydocyJoinHold = undefined;
    });
}

const BANNER = '[data-testid="first-sync-banner"]';

const setDark = (page: Page, dark: boolean) =>
  page.evaluate(
    (on) => document.documentElement.classList.toggle("dark", on),
    dark,
  );

type TrashWatch = Window & {
  __trashWatch?: MutationObserver;
  __trashSeen?: boolean;
};

/**
 * Run in a page (or as an init script, before it has a body): records
 * whether the Trash notice shows there at any moment from now on (#446: a
 * joined document isn't listed at once, and must never be called trashed
 * meanwhile).
 */
function installTrashWatch() {
  const scope = window as TrashWatch;
  if (scope.__trashWatch) return;
  scope.__trashSeen = false;
  scope.__trashWatch = new MutationObserver(() => {
    if (document.body?.textContent?.includes("is in Trash"))
      scope.__trashSeen = true;
  });
  scope.__trashWatch.observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
  });
}

/**
 * Whether the page showed the Trash notice (undefined if it was never
 * watched, so a missed install can't pass); stops watching it.
 */
const sawTrashIn = (page: Page) =>
  page.evaluate(() => {
    const scope = window as TrashWatch;
    scope.__trashWatch?.disconnect();
    return scope.__trashSeen;
  });

/** Watches `page`; the returned check stops watching and answers. */
async function watchTrashNotice(
  page: Page,
): Promise<() => Promise<boolean | undefined>> {
  await page.evaluate(installTrashWatch);
  return () => sawTrashIn(page);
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

  const release = await holdFirstSync(guest.app);
  const sawTrash = await watchTrashNotice(page);
  await dialog.getByRole("textbox").fill(link);
  await dialog.getByRole("button", { name: "Open" }).click();
  await expect(dialog).toBeHidden();
  expect(await prompts(guest.app)).toEqual([
    "TinyDocy can't open this link.",
    "Join this live document?",
  ]);

  // Before the first sync: the skeleton and why, never the editor.
  const banner = page.locator(BANNER);
  await expect(banner.getByRole("status")).toHaveText(
    "Opening the live document. Your copy is saved here as it arrives.",
  );
  await expect(
    banner.getByRole("button", { name: "Cancel joining" }),
  ).toBeVisible();
  await expect(page.locator(EDITOR)).toHaveCount(0);
  await expect(page.locator(".dk-chip")).toHaveText("Joining…");
  await page.screenshot({ path: join(RESULTS, "share-join-wait-light.png") });
  await setDark(page, true);
  await page.screenshot({ path: join(RESULTS, "share-join-wait-dark.png") });
  await setDark(page, false);
  await release();
  await expect(banner).toBeHidden({ timeout: 30_000 });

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
  // The library listed it a moment after main made it: never called
  // trashed meanwhile (#446).
  expect(await sawTrash()).toBe(false);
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
  // Every window, this one and any the link opens, from its first frame.
  await guest.app.context().addInitScript(installTrashWatch);
  await page.evaluate(installTrashWatch);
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
  // Never called trashed before the library listed it (#446).
  for (const window of guest.app.windows())
    expect(await sawTrashIn(window)).toBe(false);
});

test("a join that never connects says why, and Cancel joining leaves it", async () => {
  const owner = await start();
  const link = await shareText(owner, "Never here");

  const guest = await start();
  const page = await firstPage(guest.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await stubPrompts(guest.app, 0);
  // Never released: the server is never reached.
  await holdFirstSync(guest.app);
  await openLinkFromMenu(guest.app);
  const dialog = page.getByRole("dialog", { name: "Open Link" });
  await dialog.getByRole("textbox").fill(link);
  await dialog.getByRole("button", { name: "Open" }).click();
  await expect(dialog).toBeHidden();

  const banner = page.locator(BANNER);
  await expect(banner).toBeVisible({ timeout: 30_000 });
  // Past the driver's grace (10 s) a dial that never syncs reads Offline.
  await expect(banner.getByRole("status")).toHaveText(
    "You're offline. The live document opens when you reconnect.",
    { timeout: 30_000 },
  );
  await expect(page.locator(".dk-chip")).toHaveText("Offline");
  await expect(page.locator(EDITOR)).toHaveCount(0);
  await page.screenshot({
    path: join(RESULTS, "share-join-offline-light.png"),
  });
  await setDark(page, true);
  await page.screenshot({ path: join(RESULTS, "share-join-offline-dark.png") });
  await setDark(page, false);

  await banner.getByRole("button", { name: "Cancel joining" }).click();
  await expect(page.getByTestId("desktop-place")).toBeVisible();
  await expect(
    page.getByText("Stopped joining. The empty copy is in Trash."),
  ).toBeVisible();
  await page.screenshot({
    path: join(RESULTS, "share-join-cancelled-light.png"),
  });
  // This device left the share: the link asks again, as a new join.
  await openLinkFromMenu(guest.app);
  await dialog.getByRole("textbox").fill(link);
  await dialog.getByRole("button", { name: "Open" }).click();
  await expect
    .poll(() => prompts(guest.app))
    .toEqual(["Join this live document?", "Join this live document?"]);
});
