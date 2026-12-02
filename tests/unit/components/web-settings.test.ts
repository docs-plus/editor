/**
 * W13: the web Settings dialog's pure parts (pane keys, pane list, last
 * pane), the web identity store, and the web resets' copy and Undo. The
 * dialog itself is covered end to end in `tests/e2e/web-settings.spec.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

const html = document.documentElement;

beforeEach(() => localStorage.clear());

afterEach(async () => {
  // The resets start the page's prefs runtime; left running, it rewrites
  // <html> in later files (theme.test.ts's boot script saw data-prefs).
  const runtime = await import("@/lib/prefs/runtime");
  runtime.startPrefsRuntime()();
  localStorage.clear();
  for (const name of [...html.attributes].map(({ name }) => name))
    if (name.startsWith("data-") || name === "spellcheck")
      html.removeAttribute(name);
  html.removeAttribute("style");
  html.classList.remove("dark");
  // Painting dark adds the theme-color meta; a later file expects none.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]'))
    meta.remove();
  resetModules();
});

describe("pane keys", () => {
  it("↑ ↓ wrap, Home and End jump, other keys do nothing", async () => {
    const { stepPane } = await import("@/components/settings/pane-keys");
    const panes = ["general", "page", "writing", "privacy"] as const;
    expect(stepPane(panes, "general", "ArrowDown")).toBe("page");
    expect(stepPane(panes, "privacy", "ArrowDown")).toBe("general");
    expect(stepPane(panes, "general", "ArrowUp")).toBe("privacy");
    expect(stepPane(panes, "writing", "Home")).toBe("general");
    expect(stepPane(panes, "page", "End")).toBe("privacy");
    expect(stepPane(panes, "page", "Enter")).toBeNull();
  });
});

describe("web panes", () => {
  it("lists General, Page, Writing and Privacy, and validates", async () => {
    const panes = await import("@/lib/prefs/web-settings-panes");
    expect(
      panes.WEB_SETTINGS_PANES.map((p) => panes.WEB_PANE_LABELS[p]),
    ).toEqual(["General", "Page", "Writing", "Privacy"]);
    expect(panes.isWebSettingsPane("privacy")).toBe(true);
    // The desktop-only panes are not web panes.
    expect(panes.isWebSettingsPane("storage")).toBe(false);
    expect(panes.isWebSettingsPane("about")).toBe(false);
  });

  it("remembers the last pane in tinydocy-ui, and drops a stale one", async () => {
    const { SETTINGS_PANE_CHOICE } = await import(
      "@/components/settings/web/last-pane"
    );
    const choices = await import("@/lib/remembered-choice");
    expect(choices.readChoice(SETTINGS_PANE_CHOICE).last).toBe("general");
    choices.rememberChoice(SETTINGS_PANE_CHOICE, "writing");
    expect(localStorage.getItem("tinydocy-ui")).toContain('"settingsPane"');
    expect(choices.readChoice(SETTINGS_PANE_CHOICE).last).toBe("writing");
    // Forget keeps it: a layout preference, not a formatting choice.
    choices.forgetChoices();
    expect(choices.readChoice(SETTINGS_PANE_CHOICE).last).toBe("writing");
    localStorage.setItem(
      "tinydocy-ui",
      JSON.stringify({ v: 1, slots: { settingsPane: { last: "about" } } }),
    );
    expect(choices.readChoice(SETTINGS_PANE_CHOICE).last).toBe("general");
  });
});

describe("web identity store", () => {
  it("saves to tinydocy-user and tells the status card", async () => {
    const { webIdentityStore } = await importFresh<
      typeof import("@/components/settings/panes/identity-row")
    >("@/components/settings/panes/identity-row");
    const identity = await import("@/lib/user-identity");
    let heard = 0;
    const onChange = () => heard++;
    window.addEventListener(identity.IDENTITY_CHANGE_EVENT, onChange);
    const color = identity.CARET_COLORS[4];
    const saved = await webIdentityStore.save({
      name: "  Quick Otter ",
      color,
    });
    window.removeEventListener(identity.IDENTITY_CHANGE_EVENT, onChange);
    expect(saved).toEqual({ name: "Quick Otter", color });
    expect(JSON.parse(localStorage.getItem("tinydocy-user") ?? "{}")).toEqual(
      saved,
    );
    expect(heard).toBe(1);
    expect(await webIdentityStore.load()).toEqual({
      name: "Quick Otter",
      color,
    });
  });

  it("refuses an empty name and changes nothing", async () => {
    const { webIdentityStore } = await importFresh<
      typeof import("@/components/settings/panes/identity-row")
    >("@/components/settings/panes/identity-row");
    const identity = await import("@/lib/user-identity");
    const before = identity.getUserIdentity();
    expect(
      await webIdentityStore.save({ name: "   ", color: before.color }),
    ).toBeNull();
    expect(identity.getUserIdentity()).toEqual(before);
  });
});

describe("web resets", () => {
  it("General: System for theme, contrast and motion, with Undo", async () => {
    const { resetWebGeneral } = await importFresh<
      typeof import("@/components/settings/web/web-general-pane")
    >("@/components/settings/web/web-general-pane");
    const theme = await import("@/lib/theme");
    const store = await import("@/lib/prefs/store-web");
    const announce = await import("@/lib/announce");
    theme.setTheme("dark");
    store.setA11y({ contrast: "more", motion: "reduce" });
    resetWebGeneral();
    expect(theme.readThemePreference()).toBe("system");
    expect(store.getPrefs().a11y).toEqual({
      contrast: "system",
      motion: "system",
    });
    const notice = announce.getNotice();
    expect(notice?.text).toBe("General settings reset in this browser.");
    notice?.action?.run();
    expect(theme.readThemePreference()).toBe("dark");
    expect(store.getPrefs().a11y).toEqual({
      contrast: "more",
      motion: "reduce",
    });
  });

  it("Page and Writing say “in this browser”", async () => {
    const { resetPage } = await importFresh<
      typeof import("@/components/settings/panes/page-pane")
    >("@/components/settings/panes/page-pane");
    const { resetWriting } = await import(
      "@/components/settings/panes/writing-pane"
    );
    const announce = await import("@/lib/announce");
    localStorage.setItem("tinydocy-look", "new");
    resetPage("browser");
    expect(announce.getNotice()?.text).toBe(
      "Page settings reset for all documents in this browser.",
    );
    resetWriting("browser");
    expect(announce.getNotice()?.text).toBe(
      "Writing settings reset in this browser.",
    );
  });
});
