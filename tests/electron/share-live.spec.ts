/**
 * P4.4b end to end: Share from the titlebar, the consent window, the upload
 * over the provider, the server's commit, and the chip reading Live. Copy
 * link puts the edit link on the clipboard and the popover shows it cut
 * short. Against Hocus with `HOCUS_SHARES=on` on `E2E_HOCUS_PORT` (the
 * port the desktop build was made for).
 *
 * Screenshots: `share-live-*.png` in `test-results-electron/`, copied to
 * `DESIGN_SHOTS=<dir>` when set.
 */
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";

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

let current: Launched | null = null;
let hocus: SpawnedHocus | null = null;
let dbPath = "";

test.beforeAll(async () => {
  dbPath = createTempDbPath();
  hocus = await spawnHocusAt(Number(HOCUS_PORT), {
    HOCUS_SHARES: "on",
    DB_PATH: dbPath,
    // Production's socket gate (ecosystem.config.cjs): the live document's
    // socket opens from the app's window, `Origin: app://tinydocy`.
    HOCUS_ALLOWED_ORIGINS: "https://tiny.docs.plus,app://tinydocy",
  });
});
test.afterAll(async () => {
  await hocus?.stop();
});
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== info.expectedStatus && current) {
    console.log(current.stdout.slice(-40).join("\n"));
    console.log(hocus?.logs().split("\n").slice(-30).join("\n"));
  }
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

async function shot(page: Page, name: string) {
  const path = join(RESULTS, `${name}.png`);
  mkdirSync(RESULTS, { recursive: true });
  await page.screenshot({ path });
  const design = process.env.DESIGN_SHOTS;
  if (design) {
    mkdirSync(design, { recursive: true });
    copyFileSync(path, join(design, `${name}.png`));
  }
}

function shares(): { share_id: string; status: string }[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.query("SELECT share_id, status FROM shares").all() as {
      share_id: string;
      status: string;
    }[];
  } finally {
    db.close();
  }
}

/** The text of a document as Hocus stored it (`documents.data`). */
function storedText(name: string): string {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db
      .query("SELECT data FROM documents WHERE name = ?")
      .get(name) as { data: Uint8Array } | null;
    if (!row) return "";
    const doc = new Y.Doc();
    Y.applyUpdate(doc, row.data);
    return JSON.stringify(doc.getXmlFragment("default").toJSON());
  } finally {
    db.close();
  }
}

test("Share from the titlebar goes Live once the server commits; Copy link copies the edit link", async () => {
  current = await launch({ userData: newUserData(), env: ENV });
  const page = await firstPage(current.app);
  const editor = page.locator(EDITOR).first();
  await editor.waitFor({ timeout: 60_000 });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Q4 plan");

  const chip = page.locator(".dk-chip");
  await expect(chip).toHaveText("Local");
  await shot(page, "share-live-local-light");

  const consentOpened = current.app.waitForEvent("window", {
    predicate: (p) => p.url().includes("/consent"),
  });
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const consent = await consentOpened;
  await consent.getByLabel("Your name").fill("Ana Lima");
  await consent.getByRole("button", { name: "Share live" }).click();

  await expect(chip).toHaveText("Live", { timeout: 30_000 });
  const committed = shares().filter((row) => row.status === "committed");
  expect(committed).toHaveLength(1);
  // The server stored the document itself, with the text typed here.
  await expect
    .poll(() => storedText(`share:${committed[0]?.share_id}`), {
      timeout: 15_000,
    })
    .toContain("Q4 plan");

  await chip.click();
  const popover = page.getByRole("dialog", { name: "Sharing" });
  await expect(popover).toContainText(
    "Anyone with the link can edit. Changes sync as you type.",
  );
  await popover.getByRole("button", { name: "Copy link" }).click();
  await expect(popover.getByRole("status")).toHaveText(
    "Link copied. Anyone with it can edit.",
  );
  const copied = await current.app.evaluate(({ clipboard }) =>
    clipboard.readText(),
  );
  const url = new URL(copied);
  expect(url.pathname).toBe(`/s/${committed[0]?.share_id}`);
  expect(parseLinkFragment(url.hash.slice(1)).kind).toBe("edit");
  // Shown cut short: the secret never appears on screen.
  await expect(popover).toContainText(
    `${url.host}/s/${committed[0]?.share_id.slice(0, 4)}…`,
  );
  await expect(popover).not.toContainText(url.hash.slice(3));
  await shot(page, "share-live-popover-light");

  await page.evaluate(async () => {
    const bridge = (
      window as unknown as {
        tinydocy: { invoke(c: string, a: unknown): Promise<unknown> };
      }
    ).tinydocy;
    await bridge.invoke("prefs.set", { appearance: "dark" });
  });
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await shot(page, "share-live-popover-dark");
});
