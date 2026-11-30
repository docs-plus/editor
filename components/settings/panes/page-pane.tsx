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
import { startPrefsRuntime } from "@/lib/prefs/runtime";
import { clearPage, getPrefs, setPage } from "@/lib/prefs/store-web";

import { DocWidthsRow } from "./doc-widths-row";

export const PAGE_SCOPE = "For all documents on this computer.";
export const PAGE_RESET_PILL =
  "Page settings reset for all documents on this computer.";

/** Reset Page: the Default style, with Undo back to what it was (§4.6). */
export function resetPage(): void {
  startPrefsRuntime();
  const before = getPrefs().page;
  setPage({ style: "default" });
  // Documents with their own width keep it (§4.6).
  announce(`${PAGE_RESET_PILL} Documents with their own width keep it.`, {
    done: true,
    action: {
      label: "Undo",
      run: () => (before.style === "classic" ? clearPage() : setPage(before)),
    },
  });
}

export function PagePane() {
  return (
    <>
      <PagePanel
        editor={null}
        scope={PAGE_SCOPE}
        afterWidth={<DocWidthsRow />}
      />
      <div className="st-reset">
        <Button variant="outline" size="sm" onClick={resetPage}>
          Reset to defaults
        </Button>
      </div>
    </>
  );
}
