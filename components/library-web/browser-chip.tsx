"use client";

/**
 * The library chip, **This browser** (web library §3.2, §5.1), in place of
 * desktop's "Local": its popover says what this browser promises about the
 * documents stored in it. It never says "saved permanently" or "safe".
 * Choosing the Safari copy is the only use of the user agent, and it
 * chooses copy, never behaviour (§2.7).
 */
import { type ReactNode, useEffect, useState } from "react";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ChevronDownIcon, CircleAlertIcon, MonitorIcon } from "@/lib/icons";
import {
  detectEngine,
  readPersisted,
} from "@/lib/platform/web/library/storage-health";

export type BrowserGuarantee = "persistent" | "best_effort" | "safari_tab";

/** §3.2's popover copy for each state. */
export const BROWSER_CHIP_COPY: Record<BrowserGuarantee, string> = {
  persistent:
    "Stored only in this browser on this device. Your browser has agreed to keep it unless you clear site data.",
  best_effort:
    "Stored only in this browser on this device. Your browser can delete it to free up space. Keep a backup.",
  safari_tab:
    "Stored only in Safari on this device. Safari deletes it if you don’t open TinyDocy for 7 days of browsing. Keep a backup.",
};

/** Installed (Home Screen, Dock): Safari's 7-day cap doesn't apply there. */
function isStandalone(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    window.matchMedia?.("(display-mode: window-controls-overlay)").matches ===
      true
  );
}

/** What this browser promises: Safari tabs first, whatever `persisted()` says. */
export async function browserGuarantee(): Promise<BrowserGuarantee> {
  if (detectEngine(navigator.userAgent) === "webkit" && !isStandalone())
    return "safari_tab";
  return (await readPersisted(navigator.storage))
    ? "persistent"
    : "best_effort";
}

/**
 * `card` (W6's storage card) replaces the plain copy when the host gives
 * one: the same promise, with usage and actions.
 */
export function BrowserChip({
  card,
  open,
  onOpenChange,
  warning,
}: {
  card?: ReactNode;
  /** Controlled by the host when it opens the card itself (W7 reminder). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** §9 "Can't save": the chip shows ⚠ with this text label (W6). */
  warning?: string;
} = {}) {
  const [guarantee, setGuarantee] = useState<BrowserGuarantee | null>(null);
  useEffect(() => {
    let live = true;
    void browserGuarantee().then((value) => {
      if (live) setGuarantee(value);
    });
    return () => {
      live = false;
    };
  }, []);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger className="lw-chip" data-testid="browser-chip">
        <MonitorIcon aria-hidden="true" />
        <span>This browser</span>
        {warning ? (
          <span className="lw-chip-warning">
            <CircleAlertIcon aria-hidden="true" />
            <span className="sr-only">{warning}</span>
          </span>
        ) : null}
        <ChevronDownIcon aria-hidden="true" className="lw-chip-caret" />
      </PopoverTrigger>
      <PopoverContent align="end" className="lw-chip-popover">
        {card ?? (
          <>
            <p className="lw-chip-heading">Where these documents are</p>
            <p>{BROWSER_CHIP_COPY[guarantee ?? "best_effort"]}</p>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
