/**
 * P4.4a: going live starts in the consent window main owns. Against a real
 * Hocus with `HOCUS_SHARES=on` on the build's sync port (`E2E_HOCUS_PORT`):
 * - with sharing off in main, `share.*` answers `shares_off`;
 * - Cancel (and Esc) publishes nothing: no share exists on the server;
 * - Share asks for a name when none is set, refuses one F2 refuses in
 *   place, moves the identity into `meta('identity')`, and creates a
 *   pending share whose row carries only hashes on the server;
 * - the consent window can't call document channels, and a document window
 *   can't answer for it;
 * - a relaunch stops the share left pending (it never committed).
 *
 * Screenshots: `share-consent-*.png` in `test-results-electron/`, copied to
 * `DESIGN_SHOTS=<dir>` when set.
 */
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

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
const SHARING = {
  TINYDOCY_SHARING: "1",
  TINYDOCY_TEST_SECRETS: "1",
  // Pairs the local test server with the link host (share-endpoint.ts).
  TINYDOCY_SHARE_LINK_HOST: "tiny.docs.plus",
};

type Result = { ok: boolean; value?: unknown; error?: { code: string } };

let current: Launched | null = null;
let hocus: SpawnedHocus | null = null;
let dbPath = "";

test.beforeAll(async () => {
  dbPath = createTempDbPath();
  hocus = await spawnHocusAt(Number(HOCUS_PORT), {
    HOCUS_SHARES: "on",
    DB_PATH: dbPath,
  });
});
test.afterAll(async () => {
  await hocus?.stop();
});
test.afterEach(async () => {
  const info = test.info();
  // On failure, main's last diagnostics lines (event names, never secrets).
  if (info.status !== info.expectedStatus && current)
    console.log(current.stdout.slice(-40).join("\n"));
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

const invoke = (page: Page, channel: string, args: unknown) =>
  page.evaluate(
    ([c, a]) =>
      (
        window as unknown as {
          tinydocy: { invoke(c: string, a: unknown): Promise<Result> };
        }
      ).tinydocy.invoke(c as string, a),
    [channel, args] as const,
  );

/** A document window with a titled document, and that document's id. */
async function titledDocument(
  launched: Launched,
  title: string,
): Promise<{ page: Page; docId: string }> {
  const page = await firstPage(launched.app);
  const editor = page.locator(EDITOR).first();
  await editor.waitFor({ timeout: 60_000 });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(title);
  const docIdNow = async () => {
    const sidebar = (await invoke(page, "index.sidebar", {})) as {
      value?: { docs: { id: string; title: string }[] };
    };
    return sidebar.value?.docs.find((doc) => doc.title === title)?.id;
  };
  await expect.poll(docIdNow, { timeout: 15_000 }).toBeTruthy();
  return { page, docId: (await docIdNow()) as string };
}

function serverShares(): { status: string; edit_hash: Uint8Array }[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.query("SELECT status, edit_hash FROM shares").all() as {
      status: string;
      edit_hash: Uint8Array;
    }[];
  } finally {
    db.close();
  }
}

async function consentWindow(launched: Launched): Promise<Page> {
  return launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/consent"),
  });
}

test("sharing is off unless main runs with TINYDOCY_SHARING=1", async () => {
  current = await launch({ userData: newUserData() });
  const { page, docId } = await titledDocument(current, "Off");
  expect(await invoke(page, "share.info", {})).toMatchObject({
    ok: false,
    error: { code: "shares_off" },
  });
  expect(await invoke(page, "share.start", { docId })).toMatchObject({
    ok: false,
    error: { code: "shares_off" },
  });
});

test("the flag alone doesn't turn sharing on: no paired server and link host, no Share or Join", async () => {
  current = await launch({
    userData: newUserData(),
    env: { TINYDOCY_SHARING: "1", TINYDOCY_TEST_SECRETS: "1" },
  });
  const { page, docId } = await titledDocument(current, "Unpaired");
  for (const [channel, args] of [
    ["share.info", {}],
    ["share.start", { docId }],
    ["share.join", { url: `https://tiny.docs.plus/s/${docId}#e=x` }],
  ] as const)
    expect(await invoke(page, channel, args)).toMatchObject({
      ok: false,
      error: { code: "shares_off" },
    });
});

test("Cancel publishes nothing; Share asks for a name, moves it and creates a pending share", async () => {
  const userData = newUserData();
  current = await launch({ userData, env: SHARING });
  const { page, docId } = await titledDocument(current, "Q4 plan");
  const before = serverShares().length;

  expect(await invoke(page, "share.info", {})).toMatchObject({
    ok: true,
    value: { enabled: true, shares: true },
  });

  // Cancel: the window closes and nothing reaches the server.
  let opened = consentWindow(current);
  let started = invoke(page, "share.start", { docId });
  let consent = await opened;
  await expect(consent.getByRole("heading")).toHaveText(
    "Share “Q4 plan” live?",
  );
  await expect(
    consent.getByText("Anyone with the link can edit."),
  ).toBeVisible();
  await expect(consent.getByLabel("Your name")).toBeVisible();
  await shot(consent, "share-consent-light");
  await consent.getByRole("button", { name: "Cancel" }).click();
  expect(await started).toEqual({
    ok: true,
    value: { started: false, connection: null },
  });
  expect(serverShares()).toHaveLength(before);
  expect(await invoke(page, "share.state", { docId })).toEqual({
    ok: true,
    value: null,
  });

  // Esc is Cancel too.
  opened = consentWindow(current);
  started = invoke(page, "share.start", { docId });
  consent = await opened;
  await consent.getByLabel("Your name").waitFor();
  // The window closes while the key is still down.
  await consent.keyboard.press("Escape").catch(() => undefined);
  expect((await started).value).toEqual({ started: false, connection: null });

  // Share: a name F2 refuses is refused in place, then a good one goes.
  opened = consentWindow(current);
  started = invoke(page, "share.start", {
    docId,
    identity: { name: "Gentle Bear", color: "#4DB6AC" },
  });
  consent = await opened;
  const name = consent.getByLabel("Your name");
  await name.fill("  ‮ ");
  await consent.getByRole("button", { name: "Share live" }).click();
  await expect(consent.locator("p[role=alert]")).toHaveText("Enter a name.");
  await shot(consent, "share-consent-error-light");

  // The consent window may only answer for itself.
  expect(await invoke(consent, "doc.open", { docId })).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await invoke(page, "consent.answer", { accept: true })).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });

  await name.fill("Ana Lima");
  await consent.getByRole("button", { name: "Share live" }).click();
  const result = (await started) as {
    ok: boolean;
    value: {
      started: boolean;
      connection: { documentName: string; role: string; token: string };
    };
  };
  expect(result.ok).toBe(true);
  expect(result.value.started).toBe(true);
  expect(result.value.connection.role).toBe("edit");
  expect(result.value.connection.documentName).toMatch(/^share:/);

  // The identity moved into the library with the window's own colour.
  expect(await invoke(page, "identity.get", {})).toEqual({
    ok: true,
    value: { name: "Ana Lima", color: "#4DB6AC" },
  });
  // Pending until the upload commits it (P4.4b): no link yet for anyone.
  expect(await invoke(page, "share.state", { docId })).toMatchObject({
    ok: true,
    value: { status: "pending", role: "edit", owner: true },
  });
  const shares = serverShares();
  expect(shares).toHaveLength(before + 1);
  expect(shares.at(-1)?.status).toBe("pending");
  // The server holds a hash, never the token the window got.
  expect(
    Buffer.from(shares.at(-1)?.edit_hash ?? []).toString("base64url"),
  ).not.toBe(result.value.connection.token);

  // A relaunch never publishes it: the pending share is stopped.
  await current.app.close();
  current = await launch({ userData, env: SHARING });
  await firstPage(current.app);
  await expect
    .poll(() => serverShares().at(-1)?.status, { timeout: 15_000 })
    .toBe("ended");
});

test("the consent window in dark", async () => {
  current = await launch({ userData: newUserData(), env: SHARING });
  const { page, docId } = await titledDocument(current, "Dark");
  await invoke(page, "prefs.set", { appearance: "dark" });
  const opened = consentWindow(current);
  const started = invoke(page, "share.start", { docId });
  const consent = await opened;
  await consent.getByRole("heading").waitFor();
  await expect(consent.locator("html")).toHaveClass(/\bdark\b/);
  await shot(consent, "share-consent-dark");
  await consent.getByRole("button", { name: "Cancel" }).click();
  await started;
});
