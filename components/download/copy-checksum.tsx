"use client";

import { useEffect, useState } from "react";

import { announce } from "@/lib/announce";

/**
 * Copies one file's SHA-256 (brand design §4.2): the button names what it
 * copies, says "Copied" for a moment, and announces it once.
 */
export function CopyChecksum({
  name,
  sha256,
}: {
  name: string;
  sha256: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="dl-copy"
      data-copied={copied ? "" : undefined}
      aria-label={`Copy SHA-256 for ${name}`}
      onClick={() => {
        void navigator.clipboard?.writeText(sha256).then(
          () => {
            setCopied(true);
            announce("Copied");
          },
          () => announce("Couldn't copy. Select the checksum instead."),
        );
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
