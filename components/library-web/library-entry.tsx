"use client";

/**
 * The library page's client boundary: `LibraryRoot` opens IndexedDB and
 * the editor, so it runs in the browser only (`ssr: false`), over the
 * server-rendered skeleton.
 */
import dynamic from "next/dynamic";

import { LibrarySkeleton } from "./library-skeleton";

const LibraryRoot = dynamic(
  () => import("./library-root").then((module) => module.LibraryRoot),
  { ssr: false, loading: () => <LibrarySkeleton /> },
);

export function LibraryEntry() {
  return <LibraryRoot />;
}
