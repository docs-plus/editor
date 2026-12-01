/**
 * A real share server for `/s/` specs: shares made the way a client makes
 * them (S1: secrets here, hashes to the server) and links opened in fresh
 * browser profiles pointed at that server. The specs spawn their own Hocus
 * (`spawnHocus`) and need `next dev` with `NEXT_PUBLIC_SHARES=1`.
 */
import { createHash, hkdfSync, randomBytes, randomUUID } from "node:crypto";

import { type Browser, expect, type Page } from "@playwright/test";

import { HKDF_LABELS } from "@/lib/crypto/labels";

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));
const hkdf = (input: Uint8Array, label: string) =>
  new Uint8Array(hkdfSync("sha256", input, new Uint8Array(0), label, 32));
const sha = (text: string) =>
  b64(createHash("sha256").update(unb64(text)).digest());

export type Share = { id: string; e: string; v: string; owner: string };

export async function createShare(
  httpOrigin: string,
  appOrigin: string,
): Promise<Share> {
  const e = b64(randomBytes(16));
  const owner = b64(randomBytes(16));
  const v = b64(hkdf(unb64(e), HKDF_LABELS.view));
  const authEdit = b64(hkdf(unb64(e), HKDF_LABELS.authEdit));
  const authView = b64(hkdf(unb64(v), HKDF_LABELS.authView));
  const response = await fetch(`${httpOrigin}/api/shares`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: appOrigin },
    body: JSON.stringify({
      lineage: randomUUID(),
      edit_hash: sha(authEdit),
      view_hash: sha(authView),
      owner_hash: sha(owner),
      schema: 3,
    }),
  });
  expect(response.status).toBe(201);
  const { share_id: id } = (await response.json()) as { share_id: string };
  return { id, e, v, owner };
}

/** Opens `url` in a fresh profile on `wsUrl`, through Continue in browser. */
export async function openShare(
  browser: Browser,
  wsUrl: string,
  url: string,
  options: Parameters<Browser["newContext"]>[0] = {},
): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.addInitScript((hocusUrl) => {
    (window as Window & { __HOCUS_URL?: string }).__HOCUS_URL = hocusUrl;
  }, wsUrl);
  await page.goto(url);
  await page.getByRole("button", { name: "Continue in browser" }).click();
  await expect(page.locator(".tiptap")).toBeVisible({ timeout: 20_000 });
  return page;
}

/** An owner-only call, as the sharer's device makes it (`/view-only`…). */
export async function ownerCall(
  httpOrigin: string,
  appOrigin: string,
  share: Share,
  method: string,
  suffix = "",
) {
  const response = await fetch(
    `${httpOrigin}/api/shares/${share.id}${suffix}`,
    {
      method,
      headers: { authorization: `Bearer ${share.owner}`, origin: appOrigin },
    },
  );
  expect(response.ok).toBe(true);
}
