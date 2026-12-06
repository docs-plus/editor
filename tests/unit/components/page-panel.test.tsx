import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

type PanelModule = typeof import("@/components/prefs/page-popover/page-panel");

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const html = document.documentElement;
let mounted: { root: Root; container: HTMLElement } | null = null;
let stopRuntime: (() => void) | undefined;

async function render(onReadingMode = () => {}) {
  const { PagePanel } = await importFresh<PanelModule>(
    "@/components/prefs/page-popover/page-panel",
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => {
    root.render(createElement(PagePanel, { editor: null, onReadingMode }));
  });
  const runtime = await import("@/lib/prefs/runtime");
  stopRuntime = runtime.startPrefsRuntime();
  return container;
}

/** The accessible name from `aria-labelledby`, or the element's own text. */
const nameOf = (element: Element) => {
  const ids = element.getAttribute("aria-labelledby");
  return ids
    ? ids
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
    : (element.getAttribute("aria-label") ?? element.textContent ?? "");
};

const named = (container: HTMLElement, role: string, name: string) => {
  const selector = role === "button" ? "button" : `[role="${role}"]`;
  const found = [...container.querySelectorAll(selector)].find(
    (element) => nameOf(element) === name,
  );
  if (!found) throw new Error(`No ${role} named "${name}"`);
  return found as HTMLElement;
};

/** Native radios, named by the label that wraps them. */
const radios = (group: HTMLElement) =>
  [...group.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map(
    (input) => ({ input, name: input.closest("label")?.textContent ?? "" }),
  );

const radio = (group: HTMLElement, label: string) => {
  const found = radios(group).find(({ name }) => name === label);
  if (!found) throw new Error(`No radio "${label}"`);
  return found.input;
};

const checked = (group: HTMLElement) =>
  radios(group)
    .filter(({ input }) => input.checked)
    .map(({ name }) => name);

const click = async (element: HTMLElement) => {
  await act(async () => {
    element.click();
  });
};

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});

afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted;
    await act(async () => root.unmount());
    container.remove();
    mounted = null;
  }
  stopRuntime?.();
  for (const name of [...html.attributes].map(({ name }) => name)) {
    if (name.startsWith("data-")) html.removeAttribute(name);
  }
  html.removeAttribute("style");
  localStorage.clear();
  resetModules();
});

const adjustButton = (panel: HTMLElement) =>
  [...panel.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Adjust font and spacing"),
  ) as HTMLButtonElement;

async function openAdjust(panel: HTMLElement) {
  const toggle = adjustButton(panel);
  if (toggle.getAttribute("aria-expanded") !== "true") await click(toggle);
}

describe("Page panel", () => {
  it("in classic: the previous-look line, 15 px and nothing selected", async () => {
    localStorage.setItem("tinydocy-look", "classic-kept");
    const panel = await render();
    expect(panel.textContent).toContain("You're using the previous look.");
    expect(panel.textContent).toContain("For all documents in this browser.");
    expect(panel.querySelector("output")?.textContent).toBe("15 px");
    expect(checked(named(panel, "radiogroup", "Style"))).toEqual([]);
    expect(checked(named(panel, "radiogroup", "Width"))).toEqual([]);
    await openAdjust(panel);
    expect(checked(named(panel, "radiogroup", "Spacing"))).toEqual([]);
    expect(checked(named(panel, "radiogroup", "Letter spacing"))).toEqual([]);
    expect(panel.querySelector("select")?.value).toBe("");
  });

  it("A+ leaves classic for Default at 16 px", async () => {
    localStorage.setItem("tinydocy-look", "classic-kept");
    const panel = await render();
    const group = named(panel, "group", "Text size");
    await click(named(group, "button", "Larger text"));
    expect(panel.querySelector("output")?.textContent).toBe("16 px");
    expect(panel.textContent).not.toContain("previous look");
    expect(checked(named(panel, "radiogroup", "Style"))).toEqual(["Default"]);
    expect(html.getAttribute("data-page-style")).toBe("default");
  });

  it("a width applies at once, and the style shows Custom with a reset", async () => {
    localStorage.setItem("tinydocy-look", "new");
    const panel = await render();
    const width = named(panel, "radiogroup", "Width");
    expect(checked(width)).toEqual(["Standard"]);
    await click(radio(width, "Wide"));
    expect(checked(width)).toEqual(["Wide"]);
    expect(html.getAttribute("data-page-width")).toBe("wide");
    // The hint follows the choice and describes the group.
    const hint = document.getElementById(
      width.getAttribute("aria-describedby") ?? "",
    );
    expect(hint?.textContent).toBe("For tables and wide images.");
    const style = named(panel, "radiogroup", "Style");
    expect(checked(style)).toEqual(["Default · Custom"]);
    const reset = [...panel.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset to Default",
    );
    if (!reset) throw new Error("No Reset to Default");
    await click(reset);
    expect(checked(width)).toEqual(["Standard"]);
    expect(checked(style)).toEqual(["Default"]);
    expect(html.hasAttribute("data-page-width")).toBe(false);
  });

  it("names the stepper's limits and keeps focus there (aria-disabled)", async () => {
    localStorage.setItem("tinydocy-look", "new");
    localStorage.setItem(
      "tinydocy-ui",
      JSON.stringify({
        v: 1,
        slots: { page: { last: { style: "default", size: 32 }, recent: [] } },
      }),
    );
    const panel = await render();
    const group = named(panel, "group", "Text size");
    const largest = named(group, "button", "Largest text size");
    expect(largest.getAttribute("aria-disabled")).toBe("true");
    expect(largest.hasAttribute("disabled")).toBe(false);
    await click(largest);
    expect(panel.querySelector("output")?.textContent).toBe("32 px");
  });

  it("spacing is a radiogroup that applies at once", async () => {
    localStorage.setItem("tinydocy-look", "new");
    const panel = await render();
    expect(panel.textContent).not.toContain("Letter spacing");
    await openAdjust(panel);
    const spacing = named(panel, "radiogroup", "Spacing");
    expect(checked(spacing)).toEqual(["Normal"]);
    await click(radio(spacing, "Relaxed"));
    expect(html.getAttribute("data-spacing")).toBe("relaxed");
  });

  it("Adjust font and spacing: Font and Letter spacing apply at once", async () => {
    localStorage.setItem("tinydocy-look", "new");
    const panel = await render();
    const toggle = adjustButton(panel);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const select = panel.querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("default");
    await act(async () => {
      select.value = "serif";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(html.getAttribute("data-page-font")).toBe("serif");
    const letters = named(panel, "radiogroup", "Letter spacing");
    await click(radio(letters, "Wider"));
    expect(html.getAttribute("data-letters")).toBe("wider");
    expect(checked(named(panel, "radiogroup", "Style"))).toEqual([
      "Default · Custom",
    ]);
  });

  it("a style sets every knob: High legibility", async () => {
    localStorage.setItem("tinydocy-look", "new");
    const panel = await render();
    await click(radio(named(panel, "radiogroup", "Style"), "High legibility"));
    expect(html.getAttribute("data-page-style")).toBe("legible");
    expect(html.getAttribute("data-text-size")).toBe("20");
    expect(html.getAttribute("data-page-width")).toBe("narrow");
    expect(html.getAttribute("data-spacing")).toBe("relaxed");
    expect(html.getAttribute("data-page-font")).toBe("legible");
    expect(html.getAttribute("data-letters")).toBe("wider");
    expect(panel.querySelector("output")?.textContent).toBe("20 px");
    await click(radio(named(panel, "radiogroup", "Style"), "Default"));
    for (const name of [
      "data-text-size",
      "data-page-width",
      "data-spacing",
      "data-page-font",
      "data-letters",
    ])
      expect(html.hasAttribute(name)).toBe(false);
  });

  it("Page settings… stays off the web while W13 is dark", async () => {
    const panel = await render();
    expect(panel.textContent).not.toContain("Page settings…");
  });

  it("Page settings… is offered on the web with the dialog on (W13)", async () => {
    window.__TINYDOCY_WEB_SETTINGS = true;
    try {
      // Clicking it opens the Settings dialog: `tests/e2e/web-settings.spec.ts`.
      const panel = await render();
      expect(named(panel, "button", "Page settings…")).toBeTruthy();
    } finally {
      delete window.__TINYDOCY_WEB_SETTINGS;
    }
  });

  it("reading mode is a switch; turning it on closes the surface", async () => {
    localStorage.setItem("tinydocy-look", "new");
    let closed = 0;
    const panel = await render(() => closed++);
    const reading = named(panel, "switch", "Reading mode");
    expect((reading as HTMLInputElement).checked).toBe(false);
    await click(reading);
    expect(html.hasAttribute("data-reading")).toBe(true);
    expect(closed).toBe(1);
    expect((reading as HTMLInputElement).checked).toBe(true);
    await click(reading);
    expect(html.hasAttribute("data-reading")).toBe(false);
    expect(closed).toBe(1);
  });

  it("without an editor there is no outline switch", async () => {
    const panel = await render();
    expect(panel.textContent).not.toContain("Show the outline");
  });
});
