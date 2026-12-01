"use client";

/**
 * Settings › Writing (preferences design §4.1, §4.6): spelling, smart
 * quotes, the simplified toolbar, remembering your place, and forgetting
 * formatting choices. They are the renderer's preferences, which every
 * window of the app shares and applies as soon as one changes them.
 */
import { useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import { startPrefsRuntime } from "@/lib/prefs/runtime";
import type { BooleanPref } from "@/lib/prefs/schema";
import {
  getPrefs,
  setBooleanPref,
  subscribePrefs,
} from "@/lib/prefs/store-web";
import {
  forgetChoices,
  readChoice,
  rememberChoice,
  STORAGE_KEYS,
  subscribeChoices,
  TOOLBAR_DENSITY_CHOICE,
  type ToolbarDensity,
} from "@/lib/remembered-choice";

import { SettingRow, SettingSwitch } from "../controls";
import { PLACE_WORDS, type SettingsPlace } from "../place";

/** The spelling row's hint: desktop names its menu; browsers check their own way. */
const SPELLING_HINTS: Record<SettingsPlace, string> = {
  computer: "The same setting as Edit › Spelling.",
  browser: "Uses your browser's spelling dictionary.",
};

const readDensity = (): ToolbarDensity =>
  readChoice(TOOLBAR_DENSITY_CHOICE).last;

type WritingState = {
  spellcheck: boolean;
  smartQuotes: boolean;
  rememberPlace: boolean;
  density: ToolbarDensity;
};

function writingState(): WritingState {
  const prefs = getPrefs();
  return {
    spellcheck: prefs.spellcheck,
    smartQuotes: prefs.smartQuotes,
    rememberPlace: prefs.rememberPlace,
    density: readDensity(),
  };
}

function setPref(name: BooleanPref, value: boolean): void {
  startPrefsRuntime();
  setBooleanPref(name, value);
}

/** Reset Writing (§4.6): every row's default, with Undo. */
export function resetWriting(place: SettingsPlace = "computer"): void {
  const before = writingState();
  const apply = (state: WritingState) => {
    setPref("spellcheck", state.spellcheck);
    setPref("smartQuotes", state.smartQuotes);
    setPref("rememberPlace", state.rememberPlace);
    rememberChoice(TOOLBAR_DENSITY_CHOICE, state.density);
  };
  apply({
    spellcheck: true,
    smartQuotes: true,
    rememberPlace: true,
    density: "full",
  });
  announce(`Writing settings reset ${PLACE_WORDS[place]}.`, {
    done: true,
    action: { label: "Undo", run: () => apply(before) },
  });
}

/** Forget my formatting choices… (§4.6): settings stay; Undo puts them back. */
export function forgetFormatting(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORAGE_KEYS.choices);
  } catch {
    saved = null;
  }
  forgetChoices();
  announce("Formatting choices forgotten. Your settings stay.", {
    done: true,
    action: saved
      ? {
          label: "Undo",
          run: () => {
            try {
              localStorage.setItem(STORAGE_KEYS.choices, saved);
            } catch {
              // Storage blocked: nothing to put back.
            }
          },
        }
      : undefined,
  });
}

const subscribe = (listener: () => void) => {
  const offPrefs = subscribePrefs(listener);
  const offChoices = subscribeChoices(listener);
  return () => {
    offPrefs();
    offChoices();
  };
};

/** A stable snapshot for `useSyncExternalStore` (one per distinct state). */
let snapshot: WritingState | null = null;
function readSnapshot(): WritingState {
  const next = writingState();
  if (
    !snapshot ||
    snapshot.spellcheck !== next.spellcheck ||
    snapshot.smartQuotes !== next.smartQuotes ||
    snapshot.rememberPlace !== next.rememberPlace ||
    snapshot.density !== next.density
  )
    snapshot = next;
  return snapshot;
}

export function WritingPane({ place = "computer" }: { place?: SettingsPlace }) {
  const state = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
  return (
    <>
      <SettingRow
        label="Check spelling while typing"
        hint={SPELLING_HINTS[place]}
        inline
      >
        {({ labelId, hintId }) => (
          <SettingSwitch
            labelId={labelId}
            hintId={hintId}
            checked={state.spellcheck}
            onChange={(on) => setPref("spellcheck", on)}
          />
        )}
      </SettingRow>

      <SettingRow
        label="Smart quotes and dashes"
        hint={
          "Turns “straight” quotes into curly ones and -- into a dash as you type. Never in code."
        }
        inline
      >
        {({ labelId, hintId }) => (
          <SettingSwitch
            labelId={labelId}
            hintId={hintId}
            checked={state.smartQuotes}
            onChange={(on) => setPref("smartQuotes", on)}
          />
        )}
      </SettingRow>

      <SettingRow
        label="Simplified toolbar"
        hint="Shows the most-used buttons. The rest are in ⋯."
        inline
      >
        {({ labelId, hintId }) => (
          <SettingSwitch
            labelId={labelId}
            hintId={hintId}
            checked={state.density === "simple"}
            onChange={(on) =>
              rememberChoice(TOOLBAR_DENSITY_CHOICE, on ? "simple" : "full")
            }
          />
        )}
      </SettingRow>

      <SettingRow
        label="Remember my place in each document"
        hint={`Opens each document at the section you were reading. Kept ${PLACE_WORDS[place]} only.`}
        inline
      >
        {({ labelId, hintId }) => (
          <SettingSwitch
            labelId={labelId}
            hintId={hintId}
            checked={state.rememberPlace}
            onChange={(on) => {
              setPref("rememberPlace", on);
              if (!on)
                announce("Places forgotten. Documents now open at the top.", {
                  done: true,
                });
            }}
          />
        )}
      </SettingRow>

      <SettingRow
        label="Formatting choices"
        hint="Clears remembered colours, list style, table size and recent commands. Your settings stay."
      >
        {({ hintId }) => (
          <Button
            variant="outline"
            size="sm"
            aria-describedby={hintId}
            onClick={forgetFormatting}
          >
            Forget my formatting choices…
          </Button>
        )}
      </SettingRow>

      <div className="st-reset">
        <Button variant="outline" size="sm" onClick={() => resetWriting(place)}>
          Reset to defaults
        </Button>
      </div>
    </>
  );
}
