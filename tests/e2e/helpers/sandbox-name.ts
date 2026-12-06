import type { APIRequestContext } from "@playwright/test";

/**
 * The sandbox's install name for the server under test: "TinyDocy Sandbox"
 * once My documents is on (`NEXT_PUBLIC_LIBRARY=1`, brand design §2.3),
 * else "TinyDocy". The library's manifest answers only with the flag on.
 */
export async function sandboxAppName(
  request: APIRequestContext,
): Promise<string> {
  const library = await request.get("/library.webmanifest");
  return library.ok() ? "TinyDocy Sandbox" : "TinyDocy";
}
