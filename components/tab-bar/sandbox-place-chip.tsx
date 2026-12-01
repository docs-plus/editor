"use client";

/**
 * The sandbox's place chip, **Public** (web library §5.1, W5), and its
 * "My documents" link: the two places are labelled as different places
 * (W-D6). Rendered only while `NEXT_PUBLIC_LIBRARY` is on; the tab bar
 * checks the flag inline, so a build without the library leaves this out.
 *
 * On a phone (a coarse pointer below 768 px) the 38 px strip can't give it
 * a 44 px target, so it moves to the top of the Aa sheet (M21,
 * `PlaceRow`); a touch tablet keeps it here with a 44 px hit area.
 */
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { t } from "@/lib/i18n/t-core";
import { ChevronDownIcon, UsersIcon } from "@/lib/icons";
import {
  copyToLibrary,
  PUBLIC_CHIP_COPY,
  type SandboxCopy,
} from "@/lib/library/sandbox-place";
import { LIBRARY_PATH } from "@/lib/library/surface";

export function SandboxPlaceChip({
  getCopy,
}: {
  /** Encodes the open document now; null when none is open. */
  getCopy?: () => SandboxCopy | null;
}) {
  return (
    // Phones: the Aa sheet's place row instead (M21).
    <div className="flex shrink-0 items-center gap-1 px-1 max-md:pointer-coarse:hidden">
      <Popover>
        <PopoverTrigger
          // A touch tablet: a 44 px hit area around the 28 px chip (§5.3).
          className="relative inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-xs text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:top-1/2 pointer-coarse:before:h-11 pointer-coarse:before:-translate-y-1/2 pointer-coarse:before:content-['']"
          data-testid="public-chip"
        >
          <UsersIcon aria-hidden="true" className="size-3.5" />
          {t("tabs.place.public", "Public")}
          <ChevronDownIcon aria-hidden="true" className="size-3 opacity-60" />
        </PopoverTrigger>
        <PopoverContent align="end" className="max-w-xs leading-snug">
          <p>{PUBLIC_CHIP_COPY}</p>
          {/* A full page load: the library is another place (§5.1). */}
          <div className="flex flex-wrap gap-2">
            <a
              href={LIBRARY_PATH}
              className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-accent"
            >
              {t("tabs.place.openLibrary", "Open My documents")}
            </a>
            {getCopy ? (
              <button
                type="button"
                onClick={() => copyToLibrary(getCopy)}
                className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-accent"
              >
                {t("tabs.place.copy", "Copy to My documents")}
              </button>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
      <a
        href={LIBRARY_PATH}
        className="whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-sm:hidden"
      >
        {t("tabs.place.library", "My documents")}
      </a>
    </div>
  );
}
