"use client";

/**
 * The backup folder in the web library (web library §6.3, W8), Chromium
 * only: the storage card's **Back up to a folder…**, **Reconnect** and
 * **Choose another folder…**, and the mirror, which runs when the library
 * opens, every `MIRROR_INTERVAL_MS`, and when the tab is hidden. The rules
 * are `lib/platform/web/library/backup-folder.ts`, loaded only where the
 * browser can pick a folder.
 *
 * Choose and Reconnect start the picker or `requestPermission` first thing
 * in the click (the browser needs the gesture), and do the rest after.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type {
  FolderHandle,
  FolderStatus,
} from "@/lib/platform/web/library/backup-folder";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";

const loadFolder = () => import("@/lib/platform/web/library/backup-folder");

/** Same as `MIRROR_INTERVAL_MS`, here so the interval starts with the effect. */
export const MIRROR_EVERY_MS = 5 * 60_000;

type PickerHost = {
  showDirectoryPicker?: (options: {
    id: string;
    mode: "readwrite";
  }) => Promise<FolderHandle>;
};

/** Chromium's folder picker (§6.3: Firefox and Safari have none). */
export const canPickFolder = () =>
  typeof window !== "undefined" &&
  typeof (window as PickerHost).showDirectoryPicker === "function";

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

const browserLocks = async () =>
  (await import("@/lib/platform/web/library/web-lease")).browserLocks();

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
  /** The chosen folder, for Reconnect's `requestPermission` in the click. */
  const handle = useRef<FolderHandle | null>(null);

  /** Whether the reminder last heard the folder was healthy. */
  const healthy = useRef(false);

  const refresh = useCallback(async () => {
    const { folderStatus, metaFolderStore } = await loadFolder();
    const store = metaFolderStore(db);
    handle.current = (await store.get())?.handle ?? null;
    const next = await folderStatus(store);
    setStatus(next);
    // The reminder re-reads the library only when the answer it depends on
    // changes, not after every mirror (typing must cause no library reads).
    const now = next.kind === "connected";
    if (now !== healthy.current) {
      healthy.current = now;
      changed.current?.();
    }
  }, [db]);

  const mirror = useCallback(async () => {
    if (mirroring.current) return;
    mirroring.current = true;
    try {
      const { metaFolderStore, mirrorToFolder } = await loadFolder();
      await mirrorToFolder({
        library: db,
        store: metaFolderStore(db),
        locks: await browserLocks(),
      });
    } finally {
      mirroring.current = false;
      await refresh();
    }
  }, [db, refresh]);

  useEffect(() => {
    if (!canPickFolder()) return;
    setSupported(true);
    const start = () => void mirror().catch(() => {});
    const idle =
      typeof window.requestIdleCallback === "function"
        ? { id: window.requestIdleCallback(start, { timeout: 10_000 }) }
        : null;
    const timer = idle ? null : window.setTimeout(start, 2_000);
    const interval = window.setInterval(start, MIRROR_EVERY_MS);
    const onHidden = () => {
      if (document.visibilityState === "hidden") start();
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      if (idle) window.cancelIdleCallback(idle.id);
      if (timer !== null) window.clearTimeout(timer);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [mirror]);

  const choose = useCallback(() => {
    // The picker first, from the click; nothing awaited before it.
    const picker = (window as PickerHost).showDirectoryPicker;
    if (!picker) return;
    const picking = picker.call(window, {
      id: "tinydocy-backup",
      mode: "readwrite",
    });
    setProblem(null);
    void (async () => {
      try {
        const {
          chooseFolder,
          metaFolderStore,
          NOT_EMPTY_TEXT,
          OTHER_LIBRARY_TEXT,
          readLibraryId,
        } = await loadFolder();
        const result = await chooseFolder({
          store: metaFolderStore(db),
          picking,
          libraryId: await readLibraryId(db),
          locks: await browserLocks(),
        });
        if (result === "other_library") setProblem(OTHER_LIBRARY_TEXT);
        else if (result === "not_empty") setProblem(NOT_EMPTY_TEXT);
        else if (result === "connected") await mirror();
      } catch {
        setProblem(FOLDER_PICK_FAILED_TEXT);
      }
    })();
  }, [db, mirror]);

  const reconnect = useCallback(() => {
    // `requestPermission` first, from the click, on the handle we hold.
    const requesting = handle.current?.requestPermission?.({
      mode: "readwrite",
    });
    void (async () => {
      const { reconnectFolder } = await loadFolder();
      if (await reconnectFolder(requesting)) await mirror();
      else await refresh();
    })().catch(() => {});
  }, [mirror, refresh]);

  return { supported, status, problem, choose, reconnect };
}
