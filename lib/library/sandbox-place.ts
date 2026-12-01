/**
 * The sandbox's place, **Public** (web library §5.1, W-D6), shared by its
 * two homes: the tab strip's chip (wide screens and touch tablets) and,
 * on phones, a row at the top of the Aa sheet (phones and tablets §4.2,
 * §5.3, M21), where it gets a 44 px target the 38 px strip can't give.
 * The sandbox registers itself while it is mounted; the library never
 * does, so the Aa sheet shows the row only in the sandbox.
 */

import { t } from "@/lib/i18n/t-core";
import {
  libraryReceiveUrl,
  RECEIVE_WINDOW_NAME,
} from "@/lib/library/copy-protocol";
import { SITE_URL } from "@/lib/site-config";

/** §5.1's popover copy, in the interface language. */
export function publicChipCopy(): string {
  return t(
    "tabs.place.explain",
    "Everyone who visits {host} can see, edit and delete the documents here. For private documents, use My documents.",
    { host: new URL(SITE_URL).host },
  );
}

/** The open sandbox document, for "Copy to My documents" (§5.2). */
export type SandboxCopy = { state: Uint8Array; title: string };

export type SandboxPlace = {
  /** Encodes the open document now; null when none is open. */
  getCopy?: () => SandboxCopy | null;
};

let current: SandboxPlace | null = null;

/** The sandbox while it is mounted; returns the unregister. */
export function setSandboxPlace(place: SandboxPlace): () => void {
  current = place;
  return () => {
    if (current === place) current = null;
  };
}

/** The sandbox's place, or null in the library (or with the library off). */
export function getSandboxPlace(): SandboxPlace | null {
  return current;
}

/**
 * Copy to My documents (§5.2): opened from the tap itself, or the browser
 * blocks it; the window's name, not the URL, tells the library to expect
 * one copy.
 */
export function copyToLibrary(getCopy: SandboxPlace["getCopy"]): void {
  const copy = getCopy?.();
  if (!copy) return;
  const target = window.open(libraryReceiveUrl(), RECEIVE_WINDOW_NAME);
  void import("@/lib/library/copy-to-library").then(({ copyToMyDocuments }) =>
    copyToMyDocuments(target, copy),
  );
}
