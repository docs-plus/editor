/**
 * OF1: the desktop build has no analytics, whatever `NEXT_PUBLIC_GA_*` or a
 * stored consent says (Gate 2 allows no request at boot apart from the
 * update check). The web build keeps its opt-in GA4 unchanged. The built
 * output is checked by `scripts/desktop-export.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { snapshotEnv } from "@/tests/helpers/env-snapshot";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

type ConfigModule = typeof import("@/lib/analytics-config");
type TagModule = typeof import("@/components/analytics/google-analytics");
type AnalyticsModule = typeof import("@/lib/analytics");

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "G-OFTEST1234";
const CONSENT_KEY = "tinydocy-analytics-consent";
const restoreEnv = snapshotEnv([
  "NODE_ENV",
  "NEXT_PUBLIC_APP_TARGET",
  "NEXT_PUBLIC_GA_MEASUREMENT_ID",
]);
const mounted: { root: Root; container: HTMLElement }[] = [];

function setBuild(target: "web" | "desktop"): void {
  Object.assign(process.env, {
    NODE_ENV: "production",
    NEXT_PUBLIC_APP_TARGET: target,
    NEXT_PUBLIC_GA_MEASUREMENT_ID: ID,
  });
}

async function mountTag(): Promise<HTMLElement> {
  const { GoogleAnalytics } = await importFresh<TagModule>(
    "@/components/analytics/google-analytics",
  );
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(createElement(GoogleAnalytics));
  });
  return container;
}

beforeEach(() => {
  localStorage.clear();
  // happy-dom reports automation, which keeps GA idle on its own; these
  // tests must see the target gate, not that one.
  Object.defineProperty(navigator, "webdriver", {
    configurable: true,
    get: () => false,
  });
});

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  restoreEnv();
  delete window.dataLayer;
  delete window.gtag;
  delete window[`ga-disable-${ID}`];
  localStorage.clear();
  delete (navigator as { webdriver?: boolean }).webdriver;
  resetModules();
});

describe("GA_MEASUREMENT_ID", () => {
  it("web production build: the configured ID (unchanged)", async () => {
    setBuild("web");
    const { GA_MEASUREMENT_ID } = await importFresh<ConfigModule>(
      "@/lib/analytics-config",
    );
    expect(GA_MEASUREMENT_ID).toBe(ID);
  });

  it("desktop build: null, even with a valid ID set", async () => {
    setBuild("desktop");
    const { GA_MEASUREMENT_ID } = await importFresh<ConfigModule>(
      "@/lib/analytics-config",
    );
    expect(GA_MEASUREMENT_ID).toBeNull();
  });
});

describe("GoogleAnalytics", () => {
  it("web: asks for consent when GA is configured (unchanged)", async () => {
    setBuild("web");
    const container = await mountTag();
    expect(
      container.querySelector('section[aria-label="Analytics consent"]'),
    ).not.toBeNull();
  });

  it("desktop: renders nothing and queues no gtag, even after Allow", async () => {
    setBuild("desktop");
    localStorage.setItem(CONSENT_KEY, "granted");
    const container = await mountTag();
    expect(container.innerHTML).toBe("");
    expect(document.querySelector("script#ga-gtag")).toBeNull();
    expect(window.gtag).toBeUndefined();
    expect(window.dataLayer).toBeUndefined();
  });
});

describe("trackEvent", () => {
  it("desktop: sends nothing, even if a gtag function exists", async () => {
    setBuild("desktop");
    const calls: unknown[][] = [];
    window.gtag = (...args: unknown[]) => calls.push(args);
    const { trackEvent, trackPageView } =
      await importFresh<AnalyticsModule>("@/lib/analytics");
    trackEvent("editor_ready", {});
    trackPageView("/");
    expect(calls).toEqual([]);
  });
});
