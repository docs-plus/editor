"use client";

/**
 * The backup folder in the web library (web library §6.3, W8), Chromium
 * only: the storage card's **Back up to a folder…**, **Reconnect** and
 * **Choose another folder…**, and the mirror, which runs when the library
 * opens, every `MIRROR_INTERVAL_MS`, and when the tab is hidden. The rules
 * are `lib/platform/web/library/backup-folder.ts`, loaded only where the
 * browser can pick a folder.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { FolderStatus } from "@/lib/platform/web/library/backup-folder";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";

const loadFolder = () => import("@/lib/platform/web/library/backup-folder");

/** Chromium's folder picker (§6.3: Firefox and Safari have none). */
export const canPickFolder = () =>
  typeof window !== "undefined" &&
  typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
    "function";

export type BackupFolder = {
  /** False where the browser has no folder picker: nothing shows. */
  supported: boolean;
  status: FolderStatus;
  /** Said under the folder row (another library's folder, a failed pick). */
  problem: string | null;
  choose: () => void;
  reconnect: () => void;
};

/** Proposed copy (not in §6.3): owner to confirm. */
export const FOLDER_PICK_FAILED_TEXT =
  "Couldn't use that folder. Choose another one.";

export function useBackupFolder(
  db: LibraryDb,
  /** After a mirror or a change: the reminder re-reads `folderHealthy`. */
  onChange?: () => void,
): BackupFolder {
  const [supported, setSupported] = useState(false);
  const [status, setStatus] = useState<FolderStatus>({ kind: "none" });
  const [problem, setProblem] = useState<string | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;
  const mirroring = useRef(false);

  const refresh = useCallback(async () => {
    const { folderStatus, metaFolderStore } = await loadFolder();
    setStatus(await folderStatus(metaFolderStore(db)));
    changed.current?.();
  }, [db]);

  const mirror = useCallback(async () => {
    if (mirroring.current) return;
    mirroring.current = true;
    try {
      const { metaFolderStore, mirrorToFolder } = await loadFolder();
      const { browserLocks } = await import(
        "@/lib/platform/web/library/web-lease"
      );
      await mirrorToFolder({
        library: db,
        store: metaFolderStore(db),
        locks: browserLocks(),
      });
    } finally {
      mirroring.current = false;
      await refresh();
    }
  }, [db, refresh]);

  useEffect(() => {
    if (!canPickFolder()) return;
    setSupported(true);
    let idle: number | null = null;
    const start = () => void mirror().catch(() => {});
    if (typeof window.requestIdleCallback === "function")
      idle = window.requestIdleCallback(start, { timeout: 10_000 });
    else idle = window.setTimeout(start, 2_000);
    let interval: number | null = null;
    void loadFolder().then(({ MIRROR_INTERVAL_MS }) => {
      interval = window.setInterval(start, MIRROR_INTERVAL_MS);
    });
    const onHidden = () => {
      if (document.visibilityState === "hidden") start();
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      if (idle !== null) {
        if (typeof window.cancelIdleCallback === "function")
          window.cancelIdleCallback(idle);
        window.clearTimeout(idle);
      }
      if (interval !== null) window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [mirror]);

  const choose = useCallback(() => {
    void (async () => {
      setProblem(null);
      const { chooseFolder, directoryPicker, metaFolderStore, readLibraryId } =
        await loadFolder();
      const picker = directoryPicker(window);
      if (!picker) return;
      try {
        const result = await chooseFolder({
          store: metaFolderStore(db),
          picker,
          libraryId: await readLibraryId(db),
        });
        if (result === "other_library") {
          const { OTHER_LIBRARY_TEXT } = await loadFolder();
          setProblem(OTHER_LIBRARY_TEXT);
        } else if (result === "connected") await mirror();
      } catch {
        setProblem(FOLDER_PICK_FAILED_TEXT);
      }
    })();
  }, [db, mirror]);

  const reconnect = useCallback(() => {
    void (async () => {
      const { metaFolderStore, reconnectFolder } = await loadFolder();
      if (await reconnectFolder(metaFolderStore(db))) await mirror();
      else await refresh();
    })().catch(() => {});
  }, [db, mirror, refresh]);

  return { supported, status, problem, choose, reconnect };
}
