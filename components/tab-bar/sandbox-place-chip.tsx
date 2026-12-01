"use client";

/**
 * The sandbox's place chip, **Public** (web library §5.1, W5), and its
 * "My documents" link: the two places are labelled as different places
 * (W-D6). Rendered only while `NEXT_PUBLIC_LIBRARY` is on; the tab bar
 * checks the flag inline, so a build without the library leaves this out.
 */
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ChevronDownIcon, UsersIcon } from "@/lib/icons";
import { LIBRARY_PATH } from "@/lib/library/surface";
import { SITE_URL } from "@/lib/site-config";

/** §5.1's popover copy. */
export const PUBLIC_CHIP_COPY = `Everyone who visits ${new URL(SITE_URL).host} can see, edit and delete the documents here. For private documents, use My documents.`;

export function SandboxPlaceChip() {
  return (
    <div className="flex shrink-0 items-center gap-1 px-1">
      <Popover>
        <PopoverTrigger
          className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-xs text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          data-testid="public-chip"
        >
          <UsersIcon aria-hidden="true" className="size-3.5" />
          Public
          <ChevronDownIcon aria-hidden="true" className="size-3 opacity-60" />
        </PopoverTrigger>
        <PopoverContent align="end" className="max-w-xs leading-snug">
          <p>{PUBLIC_CHIP_COPY}</p>
          {/* A full page load: the library is another place (§5.1). */}
          <a
            href={LIBRARY_PATH}
            className="self-start rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-accent"
          >
            Open My documents
          </a>
        </PopoverContent>
      </Popover>
      <a
        href={LIBRARY_PATH}
        className="whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-sm:hidden"
      >
        My documents
      </a>
    </div>
  );
}
