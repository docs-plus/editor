/**
 * The web library soak (web library §10 "Nightly", W12): three tabs on one
 * library document, on the harness's `/lease` page (the real
 * `IdbDocStore`, Web Locks and BroadcastChannel), for `LIBRARY_SOAK_MS`
 * (default 60 s; the nightly runs 30 minutes), or exactly
 * `LIBRARY_SOAK_STEPS` steps (with `LIBRARY_SOAK_SEED`, an exact replay).
 * Each step does one random thing: types a word in a tab that writes,
 * compacts the writer's rows, asks for Edit here in a mirror, reloads a
 * tab, or kills one and opens a new one. The reference is every word typed so far; after
 * each step settles, every open tab must hold all of them, and at the end
 * so must storage. Seeded (`LIBRARY_SOAK_SEED`, printed on failure).
 *
 * Run: `bun tests/harness/library/serve.ts`, then
 * `CI= bun playwright test --project=library-soak`.
 */
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

const DURATION = Number(process.env.LIBRARY_SOAK_MS ?? 60_000);
/** A fixed step count overrides the duration: the same seed, the same run. */
const STEPS = Number(process.env.LIBRARY_SOAK_STEPS ?? 0);
const SEED = Number(process.env.LIBRARY_SOAK_SEED ?? Date.now() % 1_000_000);
const TABS = 3;
/** Long enough for a batch (1 s at most), a handoff or a promotion. */
const SETTLE_MS = 1500;

/** Mulberry32: small, seeded, good enough to pick steps. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const role = (page: Page) =>
  page.evaluate(() => window.__lease?.role() ?? "pending");
const text = (page: Page) => page.evaluate(() => window.__lease?.text() ?? "");

async function openTab(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.__lease?.role() !== "pending");
  return page;
}

async function typeWord(page: Page, word: string): Promise<void> {
  const area = page.getByTestId("doc");
  await area.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(` ${word}`);
}

test("three tabs survive random typing, handoffs, reloads and kills", async ({
  context,
}, testInfo) => {
  test.setTimeout((STEPS > 0 ? STEPS * 10_000 : DURATION) + 300_000);
  testInfo.annotations.push({ type: "seed", description: String(SEED) });
  console.log(
    `library soak: LIBRARY_SOAK_SEED=${SEED}, ${STEPS > 0 ? `${STEPS} steps` : `${DURATION} ms`}`,
  );
  const next = random(SEED);
  const pick = <T>(list: readonly T[]) =>
    list[Math.floor(next() * list.length)] as T;
  const url = `/lease?doc=soak-${SEED}`;
  const tabs: Page[] = [];
  for (let i = 0; i < TABS; i++) tabs.push(await openTab(context, url));
  const typed: string[] = [];
  const counts = { type: 0, compact: 0, editHere: 0, reload: 0, kill: 0 };

  const holdsAll = async (page: Page, what: string) => {
    const now = await text(page);
    const missing = typed.filter((word) => !now.includes(word));
    expect(missing, `${what} (seed ${SEED})`).toEqual([]);
  };

  const deadline = Date.now() + DURATION;
  let step = 0;
  while (STEPS > 0 ? step < STEPS : Date.now() < deadline) {
    step++;
    const action = next();
    if (action < 0.55) {
      // Type where this browser writes (there is one writer at a time).
      const writers = [];
      for (const page of tabs)
        if ((await role(page)) === "writer") writers.push(page);
      if (writers.length > 0) {
        const word = `w${step}x${SEED}`;
        await typeWord(pick(writers), word);
        typed.push(word);
        counts.type++;
      }
    } else if (action < 0.62) {
      // Fold the rows into the snapshot while other tabs may append.
      for (const page of tabs) {
        if ((await role(page)) !== "writer") continue;
        await page.evaluate(() => window.__lease?.compact());
        counts.compact++;
        break;
      }
    } else if (action < 0.74) {
      const mirrors = [];
      for (const page of tabs)
        if ((await role(page)) === "mirror") mirrors.push(page);
      if (mirrors.length > 0) {
        const page = pick(mirrors);
        const button = page.getByRole("button", {
          name: /^Edit here( anyway)?$/,
        });
        if (await button.first().isVisible()) await button.first().click();
        counts.editHere++;
      }
    } else if (action < 0.87) {
      const page = pick(tabs);
      await page.reload();
      await page.waitForFunction(() => window.__lease?.role() !== "pending");
      counts.reload++;
    } else {
      // A crash or a discard: the tab closes without asking (beforeunload
      // is skipped, pagehide still fires) and its lock goes with it.
      // Half the time it hits a writer right after it typed, before its
      // batch is saved: a mirror must rescue the word.
      let at = Math.floor(next() * tabs.length);
      if (next() < 0.5) {
        for (const [index, page] of tabs.entries()) {
          if ((await role(page)) !== "writer") continue;
          const word = `k${step}x${SEED}`;
          await typeWord(page, word);
          typed.push(word);
          at = index;
          break;
        }
      }
      await tabs[at]?.close({ runBeforeUnload: false });
      tabs[at] = await openTab(context, url);
      counts.kill++;
    }
    await tabs[0]?.waitForTimeout(SETTLE_MS);
    for (const [at, page] of tabs.entries())
      await holdsAll(page, `tab ${at} after step ${step}`);
  }

  // Storage, read through a fresh connection, holds every word.
  const stored = await tabs[0]?.evaluate(() => window.__lease?.stored());
  const missing = typed.filter((word) => !stored?.includes(word));
  expect(missing, `storage (seed ${SEED})`).toEqual([]);
  console.log(
    `library soak: ${step} steps, ${typed.length} words, ${JSON.stringify(counts)}`,
  );
});
