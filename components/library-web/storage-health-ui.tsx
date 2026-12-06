"use client";

import dynamic from "next/dynamic";
/**
 * The web library's storage health, as the root shows it (web library §9,
 * W6): saving failures (**Can't save**), **Storage almost full**, a
 * library the browser cleared (the eviction marker, §3.4), and **Delete my
 * library** (§6.5). The decisions are `storage-health.ts` and
 * `storage-states.ts`; this holds their state for the root.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { BatcherHealth } from "@/lib/platform/batcher";
import {
  EVICTION_MARKER_KEY,
  libraryWasCleared,
  readEvictionMarker,
  writeEvictionMarker,
} from "@/lib/platform/web/library/eviction";
import type { IdbDocumentIndex } from "@/lib/platform/web/library/idb-document-index";
import {
  isStorageAlmostFull,
  StorageEstimator,
} from "@/lib/platform/web/library/storage-health";
import { clearUnloadJournal } from "@/lib/platform/web/library/unload-journal";
import type { WebDocSession } from "@/lib/platform/web/library/web-doc-session";
import type { LocksLike } from "@/lib/web-locks";

// The banners and their copy load only when one shows.
const CantSaveBanner = dynamic(
  () => import("./storage-banners").then((module) => module.CantSaveBanner),
  { ssr: false },
);
const StorageAlmostFullBanner = dynamic(
  () =>
    import("./storage-banners").then(
      (module) => module.StorageAlmostFullBanner,
    ),
  { ssr: false },
);

/** `localStorage`, or undefined where the browser blocks it. */
function localStore(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export type StorageHealth = {
  /** The error code of a document whose saves are failing, or null. */
  failing: string | null;
  /** Bytes left when the browser is almost full, else null. */
  almostFullLeft: number | null;
  /** The browser cleared the library this browser held. */
  removed: boolean;
  onHealth: (docId: string, health: BatcherHealth) => void;
  noteGrowth: (bytes: number) => void;
  /** Reads the marker against the opened library's sentinel (once). */
  checkMarker: (sentinel: string | null) => void;
  /** "Start empty": this library is the one the marker names from now on. */
  startEmpty: () => void;
  /**
   * The library holds `count` documents: from the first one on, the
   * marker names this library, and a "removed" notice is over.
   */
  noteDocuments: (count: number) => void;
};

export function useStorageHealth(): StorageHealth {
  const [failing, setFailing] = useState<string | null>(null);
  const [almostFullLeft, setAlmostFullLeft] = useState<number | null>(null);
  const [removed, setRemoved] = useState(false);
  const failures = useRef(new Map<string, string>());
  const sentinel = useRef<string | null>(null);
  const estimator = useMemo(
    () =>
      typeof navigator === "undefined"
        ? null
        : new StorageEstimator(navigator.storage),
    [],
  );

  const estimate = useCallback(async () => {
    const result = await estimator?.estimate();
    setAlmostFullLeft(
      result && isStorageAlmostFull(result)
        ? result.quota - result.usage
        : null,
    );
  }, [estimator]);

  useEffect(() => {
    void estimate();
    const onVisible = () => {
      if (document.visibilityState === "visible") void estimate();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [estimate]);

  // Stable across renders: the library connection's effect holds them.
  const handlers = useMemo(
    () => ({
      onHealth: (docId: string, health: BatcherHealth) => {
        if (health.failing) failures.current.set(docId, health.failing.code);
        else failures.current.delete(docId);
        setFailing(failures.current.values().next().value ?? null);
      },
      noteGrowth: (bytes: number) => {
        estimator?.noteGrowth(bytes);
        void estimate();
      },
      checkMarker: (value: string | null) => {
        sentinel.current = value;
        // Kept until the person chooses, or documents arrive: a backup can
        // still come back. The marker itself is written only once this
        // library holds a document (`noteDocuments`, §3.4): a library
        // opened and never used leaves no marker to misread later.
        if (libraryWasCleared(readEvictionMarker(localStore()), value))
          setRemoved(true);
      },
      noteDocuments: (count: number) => {
        if (count === 0 || !sentinel.current) return;
        writeEvictionMarker(localStore(), sentinel.current);
        setRemoved(false);
      },
      startEmpty: () => {
        if (sentinel.current)
          writeEvictionMarker(localStore(), sentinel.current);
        setRemoved(false);
      },
    }),
    [estimator, estimate],
  );

  return { failing, almostFullLeft, removed, ...handlers };
}

/** The storage banners above the main area. */
export function StorageNotices({
  storage,
  session,
  index,
  onOpenTrash,
  onExportAll,
}: {
  storage: StorageHealth;
  session: WebDocSession;
  index: IdbDocumentIndex;
  onOpenTrash: () => void;
  onExportAll?: () => void;
}) {
  // As this browser's maintenance tab: only documents no tab has open.
  const emptyTrash = () =>
    void index.emptyTrash((navigator.locks as LocksLike | undefined) ?? null);
  return (
    <>
      {storage.failing ? (
        <CantSaveBanner
          code={storage.failing}
          handlers={{
            export_all: onExportAll,
            empty_trash: emptyTrash,
            try_again: () => void session.flush().catch(() => {}),
          }}
        />
      ) : null}
      {storage.almostFullLeft !== null ? (
        <StorageAlmostFullBanner
          left={storage.almostFullLeft}
          handlers={{ export_all: onExportAll, open_trash: onOpenTrash }}
        />
      ) : null}
    </>
  );
}

/**
 * Delete my library (§6.5): closes this tab's library, then deletes it.
 * Loads the library's address afresh (an empty library) once it's gone; on failure the dialog
 * says so and the documents are still there (reload to reopen them).
 */
export async function deleteThisLibrary(
  closeLibrary: () => Promise<void>,
  onBlocked: () => void,
) {
  await closeLibrary();
  // Closing saved every edit; unsaved copies of the documents go too.
  clearUnloadJournal(localStore());
  // The deleter comes with the dialog's chunk (the only module that may
  // import it), never with the library's first load.
  const { deleteLibrary } = await import(
    "@/components/library/delete-library-dialog"
  );
  const result = await deleteLibrary({
    factory: indexedDB,
    markerStorage: localStore(),
    markerKey: EVICTION_MARKER_KEY,
    onBlocked,
  });
  // A fresh load of the library's address: the history entry still names
  // a document of the deleted library.
  if (result === "deleted") {
    history.replaceState(null, "");
    location.reload();
  }
  return result;
}
