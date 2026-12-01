"use client";

/**
 * The library's storage banners (web library §9, W6): **Can't save**
 * (`role="alert"`, it blocks saving), **Storage almost full**, and the
 * main-area **Library removed** state. Copy and actions come from
 * `storage-states.ts`; an action whose handler the host doesn't give yet
 * (Export all and Import arrive with W7) isn't shown.
 */
import { Button } from "@/components/ui/button";
import { CANT_SAVE_PHONE_LINE } from "@/lib/platform/web/library/phone-storage";
import {
  cantSaveCopy,
  MAIN_AREA_COPY,
  type StateAction,
  type StateCopy,
  storageAlmostFullCopy,
} from "@/lib/platform/web/library/storage-states";

import { currentPhonePlatform } from "./phone-platform";

export type BannerHandlers = Partial<Record<StateAction, () => void>>;

const LABELS: Partial<Record<StateAction, string>> = {
  export_all: "Export all…",
  empty_trash: "Empty Trash",
  try_again: "Try again",
  open_trash: "Open Trash",
  import_backup: "Import a backup…",
  start_empty: "Start empty",
  reload: "Reload",
  import: "Import…",
};

function Actions({
  copy,
  handlers,
}: {
  copy: StateCopy;
  handlers: BannerHandlers;
}) {
  const shown = copy.actions.filter((a) => handlers[a] && LABELS[a]);
  if (shown.length === 0) return null;
  return (
    <div className="lw-actions">
      {shown.map((action) => (
        <Button
          key={action}
          size="sm"
          variant="outline"
          onClick={handlers[action]}
        >
          {LABELS[action]}
        </Button>
      ))}
    </div>
  );
}

/** Saving stopped (quota or I/O); edits stay queued in this tab. */
export function CantSaveBanner({
  code,
  handlers,
}: {
  code: string;
  handlers: BannerHandlers;
}) {
  const copy = cantSaveCopy(code);
  // Phones close background tabs without warning (§3.3, M23).
  const phone = currentPhonePlatform() !== null;
  return (
    <div
      className="lw-problem lw-problem-banner"
      role="alert"
      data-problem="cant_save"
    >
      <p>{copy.lines[0]}</p>
      {phone ? <p>{CANT_SAVE_PHONE_LINE}</p> : null}
      <Actions copy={copy} handlers={handlers} />
    </div>
  );
}

export function StorageAlmostFullBanner({
  left,
  handlers,
}: {
  left: number;
  handlers: BannerHandlers;
}) {
  const copy = storageAlmostFullCopy(left);
  return (
    <div
      className="lw-problem lw-problem-banner"
      role="status"
      data-problem="storage_almost_full"
    >
      <p>{copy.lines[0]}</p>
      <Actions copy={copy} handlers={handlers} />
    </div>
  );
}

/** The browser cleared the library: a backup can bring it back. */
export function LibraryRemoved({ handlers }: { handlers: BannerHandlers }) {
  const copy = MAIN_AREA_COPY.library_removed;
  return (
    <div className="lw-problem" role="status" data-problem="library_removed">
      <p>{copy.lines[0]}</p>
      <Actions copy={copy} handlers={handlers} />
    </div>
  );
}

/** The installed Safari app starts with a library of its own (§9). */
export function InstalledSafariEmpty({
  handlers,
}: {
  handlers: BannerHandlers;
}) {
  const copy = MAIN_AREA_COPY.installed_safari_empty;
  return (
    <div
      className="lw-problem"
      role="status"
      data-problem="installed_safari_empty"
    >
      <p>{copy.lines[0]}</p>
      <Actions copy={copy} handlers={handlers} />
    </div>
  );
}
