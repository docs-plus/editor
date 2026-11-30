"use client";

import { useEffect } from "react";

import { installInputModality } from "@/lib/input-modality";

/** The app shell's input modality listeners (M27; `lib/input-modality.ts`). */
export function InputModality() {
  useEffect(() => installInputModality(), []);
  return null;
}
