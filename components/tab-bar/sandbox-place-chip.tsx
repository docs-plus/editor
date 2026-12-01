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
import { t } from "@/lib/i18n/t-core";
import { ChevronDownIcon, UsersIcon } from "@/lib/icons";
import {
  libraryReceiveUrl,
  RECEIVE_WINDOW_NAME,
} from "@/lib/library/copy-protocol";
import { LIBRARY_PATH } from "@/lib/library/surface";
import { SITE_URL } from "@/lib/site-config";

/** §5.1's popover copy. */
export const PUBLIC_CHIP_COPY = `Everyone who visits ${new URL(SITE_URL).host} can see, edit and delete the documents here. For private documents, use My documents.`;

/** The open sandbox document, for "Copy to My documents" (§5.2). */
export type SandboxCopy = { state: Uint8Array; title: string };

export function SandboxPlaceChip({
  getCopy,
}: {
  /** Encodes the open document now; null when none is open. */
  getCopy?: () => SandboxCopy | null;
}) {
  const copyToLibrary = () => {
    const copy = getCopy?.();
    if (!copy) return;
    // Opened from the click itself, or the browser blocks it; the name,
    // not the URL, tells the library to expect one copy.
    const target = window.open(libraryReceiveUrl(), RECEIVE_WINDOW_NAME);
    void import("@/lib/library/copy-to-library").then(({ copyToMyDocuments }) =>
      copyToMyDocuments(target, copy),
    );
  };
  return (
    <div className="flex shrink-0 items-center gap-1 px-1">
      <Popover>
        <PopoverTrigger
          className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-xs text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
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
                onClick={copyToLibrary}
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
