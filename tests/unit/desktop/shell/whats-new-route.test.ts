/**
 * The What's New window (P3.4) has no preload, so it must never load
 * another app page (a document window without its bridge).
 */
import { expect, test } from "bun:test";

import { whatsNewMayLoad } from "@/desktop/main/whats-new-route";

test("only its own page", () => {
  expect(whatsNewMayLoad("app://tinydocy/whats-new")).toBe(true);
  expect(whatsNewMayLoad("app://tinydocy/whats-new/")).toBe(true);
  expect(whatsNewMayLoad("app://tinydocy/whats-new#1-2-0")).toBe(true);
  for (const url of [
    "app://tinydocy/",
    "app://tinydocy/settings",
    "app://tinydocy/whats-new-x",
    "app://other/whats-new",
    "https://tinydocy/whats-new",
    "not a url",
  ])
    expect(whatsNewMayLoad(url)).toBe(false);
});
