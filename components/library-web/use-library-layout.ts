"use client";

/**
 * The web library's layout band, live (phones and tablets §4.1–§4.3, M21):
 * `phone` below 768 px, and whether the files sidebar docks, from the
 * window width and the page preferences on `<html>` (never a measured
 * card). Re-read on resize and when the page attributes change.
 */
import { useSyncExternalStore } from "react";

import { type LibraryLayout, libraryLayout } from "@/lib/library/phone-layout";

const WATCHED = ["data-page-style", "data-text-size", "data-page-width"];

function subscribe(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  const attributes = new MutationObserver(onChange);
  attributes.observe(document.documentElement, { attributeFilter: WATCHED });
  return () => {
    window.removeEventListener("resize", onChange);
    attributes.disconnect();
  };
}

/** One string per band, so the snapshot compares by value. */
type Band = "phone" | "drawer" | "docked";

function band(): Band {
  const root = document.documentElement;
  const rootPx = Number.parseFloat(getComputedStyle(root).fontSize) || 16;
  const layout = libraryLayout(
    window.innerWidth,
    {
      style: root.getAttribute("data-page-style"),
      textSize: root.getAttribute("data-text-size"),
      width: root.getAttribute("data-page-width"),
    },
    rootPx,
  );
  if (layout.phone) return "phone";
  return layout.docked ? "docked" : "drawer";
}

const LAYOUTS: Record<Band, LibraryLayout> = {
  phone: { phone: true, docked: false },
  drawer: { phone: false, docked: false },
  docked: { phone: false, docked: true },
};

/** The server renders the docked layout; the client corrects it at once. */
export function useLibraryLayout(): LibraryLayout {
  return LAYOUTS[useSyncExternalStore<Band>(subscribe, band, () => "docked")];
}
