"use client";

/**
 * The sandbox's place on a phone (web library §5.1, phones and tablets
 * §4.2, §5.3, M21): **Public**, at the top of the Aa sheet, where it gets
 * the 44 px target the 38 px tab strip can't give (the strip hides its
 * chip on phones). It opens to the §5.1 copy, Open My documents and Copy
 * to My documents. Only the sandbox registers a place
 * (`setSandboxPlace`), so the library's documents never show it.
 */
import { useId, useState } from "react";

import { ChevronRightIcon, UsersIcon } from "@/lib/icons";
import {
  copyToLibrary,
  getSandboxPlace,
  PUBLIC_CHIP_COPY,
} from "@/lib/library/sandbox-place";
import { LIBRARY_PATH } from "@/lib/library/surface";

const ACTION =
  "inline-flex min-h-11 items-center rounded-md border border-border px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring";

export function PlaceRow() {
  const [place] = useState(getSandboxPlace);
  const [open, setOpen] = useState(false);
  const panel = useId();
  if (!place) return null;
  return (
    <section className="st-sheet-section" aria-label="Public">
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-2 rounded-md px-1 text-start text-sm"
        aria-expanded={open}
        aria-controls={panel}
        data-testid="public-place"
        onClick={() => setOpen(!open)}
      >
        <UsersIcon aria-hidden="true" className="size-4 shrink-0" />
        <span className="font-medium">Public</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          Everyone can see and edit
        </span>
        <ChevronRightIcon
          aria-hidden="true"
          className={`size-4 shrink-0 opacity-60 transition-transform motion-reduce:transition-none rtl:-scale-x-100 ${open ? "rotate-90" : ""}`}
        />
      </button>
      <div id={panel} hidden={!open} className="grid gap-2 px-1 pt-1 pb-2">
        <p className="text-sm leading-snug">{PUBLIC_CHIP_COPY}</p>
        <div className="flex flex-wrap gap-2">
          {/* A full page load: the library is another place (§5.1). */}
          <a href={LIBRARY_PATH} className={ACTION}>
            Open My documents
          </a>
          {place.getCopy ? (
            <button
              type="button"
              className={ACTION}
              onClick={() => copyToLibrary(place.getCopy)}
            >
              Copy to My documents
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
