import type { NoticeOptions } from "@/lib/announce";

/**
 * `announce()` for eager code (the editor chunk): the announcer and its
 * pill store load only when there is something to say, such as a
 * failure. A chunk that cannot load either stays silent.
 */
export function announceLater(message: string, options?: NoticeOptions): void {
  import("@/lib/announce").then(
    ({ announce }) => announce(message, options),
    () => undefined,
  );
}

/**
 * Hides the pill if it still shows `message` (an announcement whose
 * moment has passed), without loading the announcer for nothing: only
 * code that announced `message` calls it.
 */
export function dismissLater(message: string): void {
  import("@/lib/announce").then(
    ({ dismissNotice, getNotice }) => {
      const notice = getNotice();
      if (notice?.text === message) dismissNotice(notice.id);
    },
    () => undefined,
  );
}
