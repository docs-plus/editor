"use client";

/**
 * The library page's client boundary: `LibraryRoot` opens IndexedDB and
 * the editor, so it runs in the browser only (`ssr: false`), over the
 * server-rendered skeleton.
 *
 * The flag is checked inline around the `import()`: a build with
 * `NEXT_PUBLIC_LIBRARY` off then has no dynamic import to follow, so it
 * ships no library chunk and the editor's chunk group keeps one importer
 * (an imported constant, or a check in the page alone, doesn't fold away).
 */
import dynamic from "next/dynamic";

import { LibrarySkeleton } from "./library-skeleton";

const LibraryRoot =
  process.env.NEXT_PUBLIC_LIBRARY === "1"
    ? dynamic(
        () => import("./library-root").then((module) => module.LibraryRoot),
        { ssr: false, loading: () => <LibrarySkeleton /> },
      )
    : () => null;

export function LibraryEntry() {
  return <LibraryRoot />;
}
