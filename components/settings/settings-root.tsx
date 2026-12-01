"use client";

/**
 * The Settings window's page (P2.9b; UX §7, preferences design §4.1, §4.7).
 *
 * - Left: the panes as a vertical `tablist` with automatic activation (↑ ↓
 *   choose, Home and End jump); Tab moves into the pane. It opens on the
 *   pane its opener named (`?pane=`, or `settings.pane` when already
 *   open), else the last one used (`prefs.settingsPane`).
 * - The window title is the pane's name. Esc closes the window (⌘W is the
 *   menu's Close Window).
 * - Changes apply at once, in every window: main's preferences through
 *   `prefs.set`, the page and writing preferences through the renderer's
 *   store, which every window shares.
 */
import "./settings.css";

import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { installAppearanceSync } from "@/components/desktop/appearance-sync";
import { StatusPill } from "@/components/smart-toolbar/status-pill";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import {
  type DesktopPrefs,
  SETTINGS_PANES,
  type SettingsPane,
} from "@/desktop/shared/prefs-contract";

import { AboutPane } from "./panes/about-pane";
import { GeneralPane } from "./panes/general-pane";
import { PagePane } from "./panes/page-pane";
import { StoragePane } from "./panes/storage-pane";
import { UpdatesPane } from "./panes/updates-pane";
import { WritingPane } from "./panes/writing-pane";

export const PANE_LABELS: Record<SettingsPane, string> = {
  general: "General",
  page: "Page",
  writing: "Writing",
  storage: "Storage",
  updates: "Updates",
  about: "About",
};

/** The pane `?pane=` names, if it names one. */
export function paneFromQuery(search: string): SettingsPane | null {
  const pane = new URLSearchParams(search).get("pane");
  return (SETTINGS_PANES as readonly string[]).includes(pane ?? "")
    ? (pane as SettingsPane)
    : null;
}

/** The pane ↑ ↓ Home End move to from `pane`, or null for other keys. */
export function paneForKey(
  pane: SettingsPane,
  key: string,
): SettingsPane | null {
  const index = SETTINGS_PANES.indexOf(pane);
  const last = SETTINGS_PANES.length - 1;
  if (key === "ArrowDown")
    return SETTINGS_PANES[index === last ? 0 : index + 1];
  if (key === "ArrowUp") return SETTINGS_PANES[index === 0 ? last : index - 1];
  if (key === "Home") return SETTINGS_PANES[0];
  if (key === "End") return SETTINGS_PANES[last];
  return null;
}

export function SettingsRoot() {
  const [bridge] = useState<TinydocyBridge | null>(
    () => window.tinydocy ?? null,
  );
  const [prefs, setPrefs] = useState<DesktopPrefs | null>(null);
  const [pane, setPane] = useState<SettingsPane | null>(() =>
    paneFromQuery(window.location.search),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const tabs = useRef(new Map<SettingsPane, HTMLButtonElement>());
  const baseId = useId();

  const choose = useCallback((next: SettingsPane, focus = false) => {
    setPane(next);
    if (focus) tabs.current.get(next)?.focus();
  }, []);

  // The pane shown is the last one used, however it was chosen (§4.1).
  const stored = prefs?.settingsPane;
  useEffect(() => {
    if (bridge && pane && stored && pane !== stored)
      void bridge.invoke("prefs.set", { settingsPane: pane });
  }, [bridge, pane, stored]);

  useEffect(() => {
    if (!bridge) {
      setProblem("Settings are available in the TinyDocy app.");
      return;
    }
    let cancelled = false;
    const offChanged = bridge.on("prefs.changed", (next) => setPrefs(next));
    const offPane = bridge.on("settings.pane", ({ pane: next }) => {
      setPane(next);
      tabs.current.get(next)?.focus();
    });
    const offAppearance = installAppearanceSync(bridge);
    void bridge.invoke("prefs.get", {}).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setProblem("Settings couldn't be read.");
        return;
      }
      setPrefs(result.value);
      setPane((current) => current ?? result.value.settingsPane);
    });
    return () => {
      cancelled = true;
      offChanged();
      offPane();
      offAppearance();
    };
  }, [bridge]);

  // Opening Settings focuses the selected tab (§4.7).
  const focused = useRef(false);
  useEffect(() => {
    if (!pane || focused.current) return;
    focused.current = true;
    tabs.current.get(pane)?.focus();
  }, [pane]);

  // Again once prefs arrive: a pane named by the opener (`?pane=`) is set
  // before the page's own <title> is applied.
  const loaded = prefs !== null;
  useEffect(() => {
    if (pane && loaded) document.title = PANE_LABELS[pane];
  }, [pane, loaded]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      // A Select's or the pill's own Esc closes that first.
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[data-base-ui-popup-open], [role=listbox]"))
        return;
      window.close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (problem) {
    return (
      <p role="alert" className="st-problem">
        {problem}
      </p>
    );
  }
  if (!bridge || !prefs || !pane) return null;

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = paneForKey(pane, event.key);
    if (!next) return;
    event.preventDefault();
    choose(next, true);
  };

  let body: ReactNode;
  if (pane === "general") body = <GeneralPane bridge={bridge} prefs={prefs} />;
  else if (pane === "page") body = <PagePane />;
  else if (pane === "writing") body = <WritingPane />;
  else if (pane === "storage") body = <StoragePane bridge={bridge} />;
  else if (pane === "updates")
    body = <UpdatesPane bridge={bridge} prefs={prefs} />;
  else body = <AboutPane bridge={bridge} />;

  return (
    <div className="st-window" data-platform={bridge.platform}>
      <div
        className="st-nav"
        role="tablist"
        aria-orientation="vertical"
        aria-label="Settings"
      >
        {SETTINGS_PANES.map((id) => (
          <button
            key={id}
            ref={(node) => {
              if (node) tabs.current.set(id, node);
              else tabs.current.delete(id);
            }}
            type="button"
            role="tab"
            id={`${baseId}-tab-${id}`}
            aria-selected={id === pane}
            aria-controls={`${baseId}-panel`}
            tabIndex={id === pane ? 0 : -1}
            className="st-tab"
            onClick={() => choose(id)}
            onKeyDown={onTabKey}
          >
            {PANE_LABELS[id]}
          </button>
        ))}
      </div>
      <section
        id={`${baseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${pane}`}
        className="st-pane"
        data-pane={pane}
      >
        <h1 className="st-title">{PANE_LABELS[pane]}</h1>
        {body}
      </section>
      <StatusPill placement="desktop" />
    </div>
  );
}
