"use client";

/**
 * The consent page's client boundary (P4.4a): it talks to main through the
 * preload's bridge, so it renders in the browser only, in its own chunk.
 */
import dynamic from "next/dynamic";

const ConsentRoot = dynamic(
  () => import("./consent-root").then((module) => module.ConsentRoot),
  { ssr: false },
);

export function ConsentEntry() {
  return <ConsentRoot />;
}
