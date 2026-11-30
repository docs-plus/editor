/**
 * P4.0: Settings › General › Your name. The identity moves into
 * `meta('identity')` on the first change, main refuses what the F2 rules
 * refuse, it survives a restart, and the document windows' copy follows.
 *
 * Screenshots for the design review land in `test-results-electron/`
 * (`identity-*.png`); `DESIGN_SHOTS=<dir>` also copies them there.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { firstPage, type Launched, launch, newUserData, ROOT } from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

async function shot(page: Page, name: string): Promise<void> {
  const path = join(RESULTS, `${name}.png`);
  mkdirSync(RESULTS, { recursive: true });
  await page.screenshot({ path });
  const design = process.env.DESIGN_SHOTS;
  if (design) {
    mkdirSync(design, { recursive: true });
    copyFileSync(path, join(design, `${name}.png`));
  }
}

async function documentWindow(launched: Launched): Promise<Page> {
  const page = await firstPage(launched.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  return page;
}

/** Opens Settings from the menu, as ⌘, would, and returns its page. */
async function openSettings(launched: Launched): Promise<Page> {
  const opened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/settings"),
  });
  await launched.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("settings.open")?.click();
  });
  const page = await opened;
  await page.getByRole("tablist", { name: "Settings" }).waitFor();
  return page;
}

const stored = (page: Page) =>
  page.evaluate(async () => {
    const bridge = (
      window as unknown as {
        tinydocy: {
          invoke(
            c: string,
            a: unknown,
          ): Promise<{ ok: boolean; value?: unknown }>;
        };
      }
    ).tinydocy;
    return (await bridge.invoke("identity.get", {})).value ?? null;
  });

test("Your name moves into the library, refuses what F2 refuses, and persists", async () => {
  const userData = newUserData();
  current = await launch({ userData });
  const doc = await documentWindow(current);
  const settings = await openSettings(current);
  await expect(settings).toHaveTitle("General");

  // Nothing in the library yet: the row shows this computer's own identity.
  expect(await stored(settings)).toBeNull();
  const name = settings.getByLabel("Your name");
  const local = await doc.evaluate(() =>
    JSON.parse(localStorage.getItem("tinydocy-user") ?? "{}"),
  );
  await expect(name).toHaveValue(local.name);
  await expect(
    settings.getByText("Shown to people you share documents with."),
  ).toBeVisible();
  await shot(settings, "identity-general-light");

  // A name that cleans to nothing is refused, and nothing is stored.
  await name.fill("   ");
  await name.press("Enter");
  await expect(settings.locator(".st-error")).toHaveText("Enter a name.");
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await shot(settings, "identity-error-light");
  expect(await stored(settings)).toBeNull();

  await name.fill("  Ana   Lima ");
  await name.press("Enter");
  await expect(name).toHaveValue("Ana Lima");
  await expect(settings.locator(".st-error")).toHaveCount(0);
  await expect
    .poll(() => stored(settings))
    .toEqual({
      name: "Ana Lima",
      color: local.color,
    });

  await settings.getByRole("radio", { name: "Teal" }).check();
  await expect
    .poll(() => stored(settings))
    .toEqual({
      name: "Ana Lima",
      color: "#4DB6AC",
    });
  // The document windows' copy follows (same origin), so carets would too.
  await expect
    .poll(() =>
      doc.evaluate(() =>
        JSON.parse(localStorage.getItem("tinydocy-user") ?? "{}"),
      ),
    )
    .toEqual({ name: "Ana Lima", color: "#4DB6AC" });

  // Dark, and the narrow width.
  await settings.evaluate(async () => {
    const bridge = (
      window as unknown as {
        tinydocy: { invoke(c: string, a: unknown): Promise<unknown> };
      }
    ).tinydocy;
    await bridge.invoke("prefs.set", { appearance: "dark" });
  });
  await expect(settings.locator("html")).toHaveClass(/dark/);
  await shot(settings, "identity-general-dark");
  await settings.setViewportSize({ width: 390, height: 760 });
  await shot(settings, "identity-general-dark-390");
  await settings.evaluate(async () => {
    const bridge = (
      window as unknown as {
        tinydocy: { invoke(c: string, a: unknown): Promise<unknown> };
      }
    ).tinydocy;
    await bridge.invoke("prefs.set", { appearance: "light" });
  });
  await expect(settings.locator("html")).not.toHaveClass(/dark/);
  await shot(settings, "identity-general-light-390");

  // Reset to defaults keeps the name (preferences design §4.1).
  await settings.getByRole("button", { name: "Reset to defaults" }).click();
  expect(await stored(settings)).toEqual({
    name: "Ana Lima",
    color: "#4DB6AC",
  });

  // It lives in the library: a restart reads it back from main.
  await current.app.close();
  current = await launch({ userData });
  await documentWindow(current);
  const again = await openSettings(current);
  await expect(again.getByLabel("Your name")).toHaveValue("Ana Lima");
  await expect(again.getByRole("radio", { name: "Teal" })).toBeChecked();
  expect(await stored(again)).toEqual({ name: "Ana Lima", color: "#4DB6AC" });
});

test("main refuses an identity F2 refuses, whatever the page sends", async () => {
  current = await launch({ userData: newUserData() });
  await documentWindow(current);
  const settings = await openSettings(current);
  const results = await settings.evaluate(async () => {
    const bridge = (
      window as unknown as {
        tinydocy: {
          invoke(
            c: string,
            a: unknown,
          ): Promise<{ ok: boolean; error?: { code: string } }>;
        };
      }
    ).tinydocy;
    return Promise.all(
      [
        { name: "‮\u0000", color: "#E57373" },
        { name: "Sam", color: "#000000" },
        { name: "x".repeat(40), color: "#E57373" },
        { name: "Sam", color: "#E57373", admin: true },
      ].map(
        async (args) => (await bridge.invoke("identity.set", args)).error?.code,
      ),
    );
  });
  expect(results).toEqual([
    "invalid_argument",
    "invalid_argument",
    "invalid_argument",
    "invalid_argument",
  ]);
  expect(await stored(settings)).toBeNull();
});
