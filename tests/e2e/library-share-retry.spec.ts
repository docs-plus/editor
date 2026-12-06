/**
 * W10's retry contract (web library W10 row; plan §6): a share over its
 * failed-token limit refuses even valid tokens as `share_unavailable`.
 * That is never terminal: the joined document keeps its link (Paused, not
 * Ended) and reconnects by itself once the limit's window passes. Against
 * its own Hocus with a two-token limit and an 8-second window.
 *
 * Needs the same build as `library-share.spec.ts`; skipped otherwise.
 */
import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

import {
  chipConnection,
  chipState,
  libraryEditor as editor,
  joinFromLink,
  libraryProfile,
  shareIdOf,
  shareNewDocument,
} from "./helpers/library-share";

test.use({ bypassCSP: true });
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
test.skip(
  process.env.NEXT_PUBLIC_LIBRARY_SHARING !== "1",
  "needs a build with NEXT_PUBLIC_LIBRARY_SHARING=1",
);

const WINDOW_MS = 8_000;
let hocus: SpawnedHocus;
let appOrigin: string;

test.beforeAll(async ({ baseURL }) => {
  appOrigin = new URL(baseURL ?? "http://localhost:3000").origin;
  hocus = await spawnHocus({
    HOCUS_SHARES: "on",
    HOCUS_ASSETS: "readonly",
    HOCUS_SHARE_ORIGINS: appOrigin,
    SHARE_CREATION_RATE_LIMIT: "100",
    // Two wrong tokens pause the share; the address limit stays out of it
    // (it would answer `busy`, not `share_unavailable`).
    SHARE_FAILED_TOKENS_PER_SHARE: "2",
    SHARE_FAILED_TOKENS_PER_PREFIX: "1000",
    SHARE_FAILED_TOKENS_WINDOW_MS: String(WINDOW_MS),
  });
});

test.afterAll(async () => {
  await hocus?.stop();
});

/** Wrong tokens for `shareId`, as a guesser would send, until it pauses. */
async function floodWrongTokens(shareId: string): Promise<void> {
  const http = hocus.url.replace(/^ws/, "http");
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`${http}/api/shares/${shareId}/status`, {
      headers: {
        origin: appOrigin,
        authorization: `Bearer ${randomBytes(32).toString("base64url")}`,
      },
    });
    expect(response.ok).toBe(false);
  }
}

test("a share refused as share_unavailable keeps its link and reconnects", async ({
  browser,
}) => {
  const marker = `Retry ${Date.now()}`;
  const owner = await libraryProfile(browser, hocus.url);
  const guest = await libraryProfile(browser, hocus.url);
  try {
    const a = owner.page;
    const link = await shareNewDocument(a, "Busy plan", marker);
    const b = guest.page;
    await joinFromLink(b, link, marker);

    // Over the limit, the guest's next connection is refused.
    const floodedAt = Date.now();
    await floodWrongTokens(shareIdOf(link));
    await b.reload();
    await expect(editor(b)).toContainText(marker, { timeout: 30_000 });
    await expect.poll(() => chipState(b), { timeout: 10_000 }).toBe("paused");
    expect(hocus.logs()).toContain('"reason":"share_unavailable"');
    // Never Ended: the link is kept, and it keeps dialling with backoff.
    expect(await chipState(b)).not.toBe("ended");

    // Once the window passes it reconnects by itself, and syncs again.
    await expect
      .poll(() => chipConnection(b), { timeout: WINDOW_MS + 30_000 })
      .toBe("live:online");
    expect(Date.now() - floodedAt).toBeGreaterThanOrEqual(WINDOW_MS);
    await editor(b).getByText(marker).click();
    await b.keyboard.press("End");
    await b.keyboard.type(" after the pause");
    await expect(editor(a)).toContainText(`${marker} after the pause`, {
      timeout: 20_000,
    });
  } finally {
    await owner.context.close();
    await guest.context.close();
  }
});
