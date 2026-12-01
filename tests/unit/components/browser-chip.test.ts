/**
 * The library chip's copy (web library §3.2): Safari tabs get the 7-day
 * warning whatever `persisted()` says; elsewhere the copy follows it.
 */
import { afterEach, describe, expect, it } from "bun:test";

import {
  BROWSER_CHIP_COPY,
  browserGuarantee,
} from "@/components/library-web/browser-chip";

const realAgent = navigator.userAgent;
const realStorage = navigator.storage;

function stub(userAgent: string, persisted: boolean) {
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    get: () => userAgent,
  });
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    get: () => ({ persisted: async () => persisted }),
  });
}

afterEach(() => {
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    get: () => realAgent,
  });
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    get: () => realStorage,
  });
});

const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

describe("browserGuarantee", () => {
  it("follows persisted() outside Safari", async () => {
    stub(CHROME, true);
    expect(await browserGuarantee()).toBe("persistent");
    stub(CHROME, false);
    expect(await browserGuarantee()).toBe("best_effort");
  });

  it("warns a Safari tab even when persisted", async () => {
    stub(SAFARI, true);
    expect(await browserGuarantee()).toBe("safari_tab");
  });

  it("never promises more than the browser agreed to", () => {
    for (const copy of Object.values(BROWSER_CHIP_COPY)) {
      expect(copy).not.toMatch(/permanent|safe\b/i);
    }
  });
});
