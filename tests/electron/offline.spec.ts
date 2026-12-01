/**
 * The offline proof (plan §7; offline data-model audit; SEC-002): a whole
 * session (start, open the editor, type, paste an embed and a remote image,
 * quit) makes no request that leaves the machine. The embed and the image
 * wait for a click that never comes (OF2). Chromium's own net-log records
 * every URL request, socket and DNS lookup, so this catches what the page's
 * CSP report can't: Hunspell dictionary downloads (#100: on Linux
 * spellcheck is on, with the bundled dictionary, and the spec requires it
 * loaded), proxy auto-detect, prefetches, a frame the CSP allows (the
 * embed hosts).
 *
 * There is no update check yet (P3.3), so the expected number of
 * non-loopback hosts is zero, apart from the allowlist below. The sync
 * server in CI is loopback Hocus.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import {
  diagnostics,
  firstPage,
  HOCUS_PORT,
  launch,
  ROOT,
  startHocus,
  waitForEvent,
} from "./helpers";
import { nonLoopback, parseNetLog, scanNetLog } from "./netlog";

const EDITOR = '.tiptap[contenteditable="true"]';
const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const PHOTO = "https://picsum.photos/id/10/400/300";

/** Pastes as the clipboard would, at the caret. */
async function paste(page: Page, data: Record<string, string>): Promise<void> {
  await page
    .locator(EDITOR)
    .first()
    .evaluate((editor, entries) => {
      const clipboardData = new DataTransfer();
      for (const [type, value] of Object.entries(entries)) {
        clipboardData.setData(type, value);
      }
      editor.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, data);
}

const RESULTS = join(ROOT, "test-results-electron");

/**
 * Hosts allowed to appear, each with its reason. Exact names; keep it short.
 * - `[2001:4860:4860::8888]` (every OS): Chromium's IPv6 reachability
 *   probe. The resolver `connect()`s a UDP socket to Google's public DNS
 *   address to learn whether an IPv6 route exists; a UDP connect sends no
 *   packet, so nothing leaves the machine (measured on all three runners).
 * - `wpad` (Windows): the proxy auto-detect DNS lookup Chromium makes on
 *   every Windows start whatever the app does (spike S1); a lookup, never
 *   a connection.
 */
const IPV6_PROBE = "[2001:4860:4860::8888]";
const ALLOWED: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: [IPV6_PROBE],
  linux: [IPV6_PROBE],
  win32: [IPV6_PROBE, "wpad"],
};

let hocus: Awaited<ReturnType<typeof startHocus>> | null = null;

test.beforeAll(async () => {
  hocus = await startHocus(
    join(mkdtempSync(join(tmpdir(), "tinydocy-hocus-")), "db.sqlite"),
  );
});
test.afterAll(async () => {
  hocus?.kill();
  await hocus?.exited;
});

test("a session from start to quit sends nothing off the machine", async () => {
  const netLog = join(
    mkdtempSync(join(tmpdir(), "tinydocy-netlog-")),
    "net.json",
  );
  const launched = await launch({
    // Chromium switches: the app's argv filter skips them.
    args: [`--log-net-log=${netLog}`, "--net-log-capture-mode=Default"],
  });
  const { app, exited } = launched;
  const page = await firstPage(app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await page.locator(EDITOR).first().click();
  await page.keyboard.type("Offline check: a mispeled wrod and some text. ");
  // An embed and a remote image, as a document carrying them would open:
  // each draws a placeholder and loads nothing until the user asks.
  await page.keyboard.press("Enter");
  await paste(page, { "text/plain": VIDEO });
  await page.keyboard.press("Enter");
  await paste(page, {
    "text/plain": PHOTO,
    "text/html": `<img src="${PHOTO}" alt="A lake">`,
  });
  await expect(
    page.getByRole("button", { name: "Load YouTube video from youtube.com" }),
  ).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Image from picsum.photos: A lake" }),
  ).toBeVisible();
  await expect(page.locator(".tiptap iframe, .tiptap img")).toHaveCount(0);
  // Long enough for a spellcheck dictionary fetch or a prefetch to start.
  await page.waitForTimeout(5000);
  // A canary the log must show: one loopback request from main's network
  // stack. The renderer itself now makes none (storage is local).
  await app.evaluate(async ({ net }, port) => {
    await net.fetch(`http://127.0.0.1:${port}/`).catch(() => undefined);
  }, HOCUS_PORT);

  // #100: spellcheck is on. On Linux the bundled dictionary loaded (it
  // logs before the first window, so read main's ring, not stdout).
  if (process.platform === "linux")
    await waitForEvent(
      app,
      "spellcheck_dictionary_ready",
      (e) => e.language === "en-US",
      10_000,
    );
  const spellcheck = (await diagnostics(app)).filter((e) =>
    e.event.startsWith("spellcheck_"),
  );

  // Quit through the app so Chromium closes the net-log cleanly.
  await app.evaluate(({ app: electronApp }) => {
    setTimeout(() => electronApp.quit(), 0);
  });
  const code = await Promise.race([
    exited,
    new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 15_000)),
  ]);
  expect(code).toBe(0);

  const text = readFileSync(netLog, "utf8");
  const { hosts, unparsed } = scanNetLog(text);
  const leaving = nonLoopback(hosts, ALLOWED[process.platform] ?? []);
  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(
    join(RESULTS, `netlog-hosts-${process.platform}.json`),
    `${JSON.stringify({ platform: process.platform, hosts, leaving, unparsed }, null, 2)}\n`,
  );
  console.log(
    `[netlog] ${process.platform}`,
    JSON.stringify({ hosts, leaving, unparsed }),
  );

  // The log recorded the session: Chromium closed it (a strict parse, no
  // truncation repair), it has events, and it shows the canary. No event
  // floor: with local storage the app itself makes no network events, which
  // is the point.
  expect(() => JSON.parse(text)).not.toThrow();
  expect(parseNetLog(text).events?.length ?? 0).toBeGreaterThan(0);
  expect(hosts).toContain("127.0.0.1");
  expect(leaving).toEqual([]);
  // Fail closed: a peer we couldn't read counts as one.
  expect(unparsed).toEqual([]);
  // #100: no Hunspell dictionary host, ever (it isn't on any allowlist).
  expect(hosts.filter((host) => /(^|\.)gvt1\.com$/.test(host))).toEqual([]);
  // OF2: neither the embed's nor the image's host.
  expect(
    hosts.filter((host) => /(^|\.)(youtube\.com|picsum\.photos)$/.test(host)),
  ).toEqual([]);
  // ...while spellcheck is on, and no OS tried a download (not even to the
  // closed loopback URL), copied nothing short or failed a setup step.
  console.log(`[spellcheck] ${process.platform}`, JSON.stringify(spellcheck));
  expect(
    spellcheck.filter((e) => e.event !== "spellcheck_dictionary_ready"),
  ).toEqual([]);
});
