/**
 * The sandbox's offline copies, for Settings › Privacy (W13). The sandbox
 * shell provides them; the Privacy pane never imports `lib/offline` or
 * `collab-session` itself, so the web library (which shares the editor
 * and its ⋯ menu) never reaches the sandbox's socket or offline cache.
 * Without a provider, the pane shows no Offline copies row.
 */
export type OfflineCopies = {
  /** `NEXT_PUBLIC_OFFLINE_CACHE` isn't `0`. */
  enabled: boolean;
  /** Deletes them, except this tab's open documents' (`clearOfflineData`). */
  clear: () => Promise<void>;
};

let provided: OfflineCopies | null = null;

/** The sandbox shell, at mount; null at unmount. */
export function provideOfflineCopies(next: OfflineCopies | null): void {
  provided = next;
}

export function offlineCopies(): OfflineCopies | null {
  return provided;
}
