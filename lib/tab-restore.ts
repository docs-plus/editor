import { trackEvent } from "@/lib/analytics";
import { announceLater } from "@/lib/announce-later";
import { MAX_TABS_PER_CLIENT } from "@/lib/constants";
import { t } from "@/lib/i18n/t-core";
import type {
  DocumentIndex,
  RestorableEntry,
} from "@/lib/platform/document-index";

/**
 * Undo and restore for closed tabs. A lazy chunk: `useSyncedTabs` and the
 * tab bar load it on the first close or the first Recently closed open, so
 * first-load JS carries only the button and the loader.
 */

/**
 * A tab to restore. `index` is its position before it was closed (Undo puts
 * it back there); without one it is appended (Recently closed).
 */
export type RestorableTab = RestorableEntry;

/** What the restore logic needs from `useSyncedTabs`. */
export interface TabList {
  /** The tab list's index; null once the hook has unmounted. */
  index: () => DocumentIndex | null;
  activate: (id: string) => void;
  /** The open tab's id. */
  active: () => string;
}

const titleOf = (tab: RestorableTab): string =>
  tab.title || t("tabs.untitled", "Untitled");

/**
 * One message for a single tab (its title, quoted) and one for several
 * (the count), so each reads as a whole sentence in every language.
 */
function aboutTabs(
  tabs: readonly RestorableTab[],
  one: (title: string) => string,
  many: (count: number) => string,
): string {
  return tabs.length === 1 ? one(titleOf(tabs[0])) : many(tabs.length);
}

/**
 * Restores closed tabs with one request. "restored" and "not_closed" (another
 * visitor restored it first, or an earlier answer was lost) both mean the
 * document is live: it is listed again unless the shared list already has it.
 */
export async function restoreTabs(
  list: TabList,
  entries: readonly RestorableTab[],
): Promise<void> {
  const index = list.index();
  if (!index || entries.length === 0) return;
  const { items } = index.snapshot();
  const listed = new Set(items.map((item) => item.id));
  const missing = entries.filter((entry) => !listed.has(entry.id));
  if (items.length + missing.length > MAX_TABS_PER_CLIENT) {
    const max = MAX_TABS_PER_CLIENT;
    announceLater(
      aboutTabs(
        entries,
        (title) =>
          t(
            "tabs.restore.fullOne",
            "Maximum tabs reached ({max}). Close a tab to restore “{title}”.",
            { max, title },
          ),
        (count) =>
          t(
            "tabs.restore.fullMany",
            "Maximum tabs reached ({max}). Close a tab to restore {count} tabs.",
            { max, count },
          ),
      ),
    );
    return;
  }

  const results = await index.restore(entries);
  if (!results) {
    announceLater(
      aboutTabs(
        entries,
        (title) =>
          t(
            "tabs.restore.failedOne",
            "Couldn't restore “{title}”. Check your connection.",
            { title },
          ),
        (count) =>
          t(
            "tabs.restore.failedMany",
            "Couldn't restore {count} tabs. Check your connection.",
            { count },
          ),
      ),
    );
    return;
  }
  if (list.index() !== index) return;

  const back = entries.filter((entry) => {
    const result = results[entry.id];
    return result === "restored" || result === "not_closed";
  });
  const gone = entries.filter((entry) => results[entry.id] === "gone");

  if (back[0]) list.activate(back[0].id);
  const restoredCount = entries.filter(
    (entry) => results[entry.id] === "restored",
  ).length;
  if (restoredCount > 0) {
    trackEvent("tab_restore", { restored_count: restoredCount });
  }
  if (gone.length > 0) {
    announceLater(
      aboutTabs(
        gone,
        (title) =>
          t("tabs.restore.goneOne", "“{title}” can no longer be restored.", {
            title,
          }),
        (count) =>
          t(
            "tabs.restore.goneMany",
            "{count} tabs can no longer be restored.",
            {
              count,
            },
          ),
      ),
    );
  }
}

/** The pill after a close: `Closed “Title”` or `Closed N tabs`, with Undo. */
export function offerUndo(
  list: TabList,
  closed: readonly RestorableTab[],
): void {
  if (closed.length === 0) return;
  const entries = [...closed];
  const message = aboutTabs(
    entries,
    (title) => t("tabs.closedOne", "Closed “{title}”", { title }),
    (count) => t("tabs.closedMany", "Closed {count} tabs", { count }),
  );
  announceLater(message, {
    action: {
      label: t("tabs.undo", "Undo"),
      run: () => void restoreTabs(list, entries),
    },
  });
}

/** The Recently closed menu body (its own lazy chunk). */
export function loadRecentlyClosedMenu() {
  return import("@/components/tab-bar/recently-closed-menu").then(
    (m) => m.RecentlyClosedMenu,
  );
}
