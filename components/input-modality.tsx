"use client";

import { useEffect } from "react";

import { installInputModality } from "@/lib/input-modality";

/**
 * The app shell's input modality listeners (M27; `lib/input-modality.ts`).
 * The flag is read here, inline, not in the server layout: the layout's
 * import puts this module in the client bundle either way, and only an
 * inline read lets a build without the flag drop the listeners.
 */
export function InputModality() {
  useEffect(
    () =>
      process.env.NEXT_PUBLIC_TABLET_INPUT === "1"
        ? installInputModality()
        : undefined,
    [],
  );
  return null;
}
