"use client";

/**
 * Settings › Page (preferences design §4.1): the Page popover's choices
 * for every document on this computer. They are the renderer's page
 * preferences (`lib/prefs/store-web`), which every window of the app
 * shares and applies as soon as one changes them.
 */
import "@/components/prefs/page-popover/page-popover.scss";

import { PagePanel } from "@/components/prefs/page-popover/page-panel";
import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import { SCOPE_LINE } from "@/lib/prefs/page-copy";
import { startPrefsRuntime } from "@/lib/prefs/runtime";
import { clearPage, getPrefs, setPage } from "@/lib/prefs/store-web";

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
      <div className="st-reset">
        <Button variant="outline" size="sm" onClick={() => resetPage(place)}>
          Reset to defaults
        </Button>
      </div>
    </>
  );
}
