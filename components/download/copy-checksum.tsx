"use client";

import { announce } from "@/lib/announce";

/**
 * Copies one file's SHA-256 (brand design §4.2): the button names what it
 * copies and announces "Copied" once.
 */
export function CopyChecksum({
  name,
  sha256,
}: {
  name: string;
  sha256: string;
}) {
  return (
    <button
      type="button"
      className="dl-copy"
      aria-label={`Copy SHA-256 for ${name}`}
      onClick={() => {
        void navigator.clipboard?.writeText(sha256).then(
          () => announce("Copied"),
          () => announce("Couldn't copy. Select the checksum instead."),
        );
      }}
    >
      Copy
    </button>
  );
}
