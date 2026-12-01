"use client";

/**
 * Settings › General (preferences design §4.1, §4.6): Appearance and
 * Interface zoom, which main owns and applies to every window at once
 * (`prefs.set` → `nativeTheme.themeSource`, the zoom factor), and Your
 * name (P4.0, `identity-row.tsx`), which Reset to defaults keeps.
 */
import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import {
  type Appearance,
  DEFAULT_PREFS,
  type DesktopPrefs,
  type PrefsPatch,
  ZOOM_LEVELS,
  type ZoomLevel,
} from "@/desktop/shared/prefs-contract";
import { announce } from "@/lib/announce";

import { SettingRadios, SettingRow, SettingSelect } from "../controls";
import {
  bridgeIdentityStore,
  IDENTITY_HINTS,
  IdentityRow,
} from "./identity-row";

const APPEARANCE_OPTIONS = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const satisfies readonly (readonly [Appearance, string])[];

const ZOOM_OPTIONS = ZOOM_LEVELS.map((level) => [level, `${level} %`] as const);

/** The Appearance hint per OS (§4.6). */
export function appearanceHint(platform: TinydocyBridge["platform"]): string {
  if (platform === "darwin") return "Follows your Mac's light or dark setting.";
  if (platform === "win32") return "Follows your Windows colour mode.";
  return "Follows your system's light or dark style.";
}

export function GeneralPane({
  bridge,
  prefs,
}: {
  bridge: TinydocyBridge;
  prefs: DesktopPrefs;
}) {
  const set = (patch: PrefsPatch) => void bridge.invoke("prefs.set", patch);
  const mod = bridge.platform === "darwin" ? "⌘" : "Ctrl";
  const identityStore = useMemo(() => bridgeIdentityStore(bridge), [bridge]);

  const reset = () => {
    const before = { appearance: prefs.appearance, zoom: prefs.zoom };
    set({ appearance: DEFAULT_PREFS.appearance, zoom: DEFAULT_PREFS.zoom });
    announce("General settings reset on this computer.", {
      done: true,
      action: { label: "Undo", run: () => set(before) },
    });
  };

  return (
    <>
      <SettingRow
        label="Appearance"
        hint={
          prefs.appearance === "system"
            ? appearanceHint(bridge.platform)
            : undefined
        }
      >
        {({ labelId, hintId }) => (
          <SettingRadios
            labelId={labelId}
            hintId={hintId}
            value={prefs.appearance}
            options={APPEARANCE_OPTIONS}
            onChange={(appearance) => set({ appearance })}
          />
        )}
      </SettingRow>

      <SettingRow
        label="Interface zoom"
        hint={`Makes menus, the sidebar and the toolbar bigger. To make only document text bigger, use Text size (${mod}+).`}
      >
        {({ labelId, hintId }) => (
          <SettingSelect<ZoomLevel>
            labelId={labelId}
            hintId={hintId}
            value={prefs.zoom}
            options={ZOOM_OPTIONS}
            onChange={(zoom) => set({ zoom })}
          />
        )}
      </SettingRow>

      <IdentityRow store={identityStore} hint={IDENTITY_HINTS.desktop} />

      <div className="st-reset">
        <Button variant="outline" size="sm" onClick={reset}>
          Reset to defaults
        </Button>
      </div>
    </>
  );
}
