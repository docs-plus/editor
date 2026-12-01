/**
 * The dev-only pseudo-locale runtime (languages design §3.12): `?lang=`
 * picks `en-XA` or `ar-XB`, the session remembers it, and the catalog is
 * built from the English one in the browser.
 */
import { afterEach, describe, expect, it } from "bun:test";

import {
  bootPseudoLocale,
  pseudoCatalog,
  requestedPseudoLocale,
} from "@/lib/i18n/pseudo-boot";
import { setUiLocale, t, uiDir, uiLocale } from "@/lib/i18n/t-core";
import english from "@/locales/en/actions.json";

afterEach(() => {
  setUiLocale("en");
  sessionStorage.clear();
  document.documentElement.removeAttribute("dir");
  document.documentElement.lang = "en";
  history.replaceState(null, "", "/");
});

describe("requestedPseudoLocale", () => {
  it("takes the parameter first, then the session", () => {
    expect(requestedPseudoLocale("?lang=en-XA", null)).toBe("en-XA");
    expect(requestedPseudoLocale("", "ar-XB")).toBe("ar-XB");
    expect(requestedPseudoLocale("?lang=en", "ar-XB")).toBeNull();
    expect(requestedPseudoLocale("?lang=fa", null)).toBeNull();
    expect(requestedPseudoLocale("", null)).toBeNull();
  });
});

describe("pseudoCatalog", () => {
  it("covers every English message, bracketed in en-XA", async () => {
    const catalog = await pseudoCatalog("en-XA");
    for (const key of Object.keys(english)) {
      expect(catalog[key]).toStartWith("⟦");
      expect(catalog[key]).toEndWith("⟧");
    }
  });

  it("is empty for a locale that isn't a pseudo-locale", async () => {
    expect(await pseudoCatalog("fa")).toEqual({});
  });
});

describe("bootPseudoLocale", () => {
  it("stays English without a request", async () => {
    expect(await bootPseudoLocale()).toBeNull();
    expect(uiLocale()).toBe("en");
  });

  it("applies ar-XB right to left and remembers it for the session", async () => {
    history.replaceState(null, "", "/?lang=ar-XB");
    expect(await bootPseudoLocale()).toBe("ar-XB");
    expect(uiLocale()).toBe("ar-XB");
    expect(uiDir()).toBe("rtl");
    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar-XB");
    expect(t("action.mark.bold.label", "Bold")).toContain("dloB");

    setUiLocale("en");
    history.replaceState(null, "", "/");
    expect(await bootPseudoLocale()).toBe("ar-XB");

    history.replaceState(null, "", "/?lang=en");
    setUiLocale("en");
    expect(await bootPseudoLocale()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });
});
