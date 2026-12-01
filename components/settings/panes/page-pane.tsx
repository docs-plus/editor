"use client";

/**
 * Settings › Page (preferences design §4.1): the Page popover's choices
 * for every document on this computer. They are the renderer's page
 * preferences (`lib/prefs/store-web`), which every window of the app
 * shares and applies as soon as one changes them.
 */
import "@/components/prefs/page-popover/page-popover.scss";
// Chip colour tokens, so each swatch renders its own colour (C10).
import "@/lib/links/doc-links.css";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useSyncExternalStore } from "react";

import { PagePanel } from "@/components/prefs/page-popover/page-panel";
import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import { FileTextIcon } from "@/lib/icons";
import { SCOPE_LINE } from "@/lib/prefs/page-copy";
import { startPrefsRuntime } from "@/lib/prefs/runtime";
import { CHIP_COLORS, type ChipColor } from "@/lib/prefs/schema";
import {
  clearPage,
  getPrefs,
  setChipColor,
  setPage,
  subscribePrefs,
} from "@/lib/prefs/store-web";

import { SettingRow } from "../controls";

/** The six chip colours' names (C10); Blue is the default. */
export const CHIP_COLOR_NAMES: Readonly<Record<ChipColor, string>> = {
  neutral: "Neutral",
  blue: "Blue",
  green: "Green",
  amber: "Amber",
  rose: "Rose",
  teal: "Teal",
};

export const CHIP_COLOR_HINT =
  "The colour of links shown as chips. Only you see it, on this device.";

const chipColor = () => getPrefs().chipColor;

/**
 * Chip colour (search-linking §4.2a C10): a radio group of swatches, each
 * a mini chip in its colour with its name under it; the arrows move and
 * apply the choice (one Tab stop). Chips repaint through CSS alone.
 */
function ChipColorRow() {
  const value = useSyncExternalStore(subscribePrefs, chipColor, () => "blue");
  return (
    <SettingRow label="Chip colour" hint={CHIP_COLOR_HINT}>
      {({ labelId, hintId }) => (
        <RadioGroup
          className="st-chip-colors"
          aria-labelledby={labelId}
          aria-describedby={hintId}
          value={value}
          onValueChange={(next) => {
            startPrefsRuntime();
            setChipColor(next as ChipColor);
          }}
        >
          {CHIP_COLORS.map((color) => (
            // biome-ignore lint/a11y/noLabelWithoutControl: Radio.Root renders the control inside
            <label key={color} className="st-chip-color">
              <Radio.Root
                value={color}
                className="st-chip-color-radio"
                aria-label={
                  color === "blue" ? "Blue (default)" : CHIP_COLOR_NAMES[color]
                }
              >
                <span
                  className="st-chip-swatch"
                  data-chip-color={color}
                  aria-hidden="true"
                >
                  <FileTextIcon />
                </span>
              </Radio.Root>
              <span className="st-chip-color-name" aria-hidden="true">
                {CHIP_COLOR_NAMES[color]}
              </span>
            </label>
          ))}
        </RadioGroup>
      )}
    </SettingRow>
  );
}

import { PLACE_WORDS, type SettingsPlace } from "../place";
import { DocWidthsRow } from "./doc-widths-row";

export const PAGE_SCOPE = "For all documents on this computer.";
export const PAGE_RESET_PILL =
  "Page settings reset for all documents on this computer.";

/**
 * Reset Page: the Default style, with Undo back to what it was (§4.6). On
 * the desktop app, documents with their own width keep it; the sandbox
 * has none.
 */
export function resetPage(place: SettingsPlace = "computer"): void {
  startPrefsRuntime();
  const before = getPrefs().page;
  setPage({ style: "default" });
  const said =
    place === "computer"
      ? `${PAGE_RESET_PILL} Documents with their own width keep it.`
      : `Page settings reset for all documents ${PLACE_WORDS.browser}.`;
  announce(said, {
    done: true,
    action: {
      label: "Undo",
      run: () => (before.style === "classic" ? clearPage() : setPage(before)),
    },
  });
}

/**
 * The web dialog (W13, `place` "browser") shows the sandbox's Page pane:
 * its scope line, without "3 documents have their own width" (§4.2).
 */
export function PagePane({ place = "computer" }: { place?: SettingsPlace }) {
  const desktop = place === "computer";
  return (
    <>
      <PagePanel
        editor={null}
        scope={desktop ? PAGE_SCOPE : SCOPE_LINE}
        afterWidth={desktop ? <DocWidthsRow /> : undefined}
      />
      <ChipColorRow />
      <div className="st-reset">
        <Button variant="outline" size="sm" onClick={() => resetPage(place)}>
          Reset to defaults
        </Button>
      </div>
    </>
  );
}
