"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type * as Y from "yjs";

import { trackEvent } from "@/lib/analytics";
import { MAX_TABS_PER_CLIENT, PLAYGROUND_ID } from "@/lib/constants";
import { t } from "@/lib/i18n/t-core";
import type {
  DocumentIndex,
  DocumentIndexListener,
} from "@/lib/platform/document-index";
import { createGlobalTabsIndex } from "@/lib/platform/web/global-tabs-index";
import {
  loadActiveTabIdFromStorage,
  persistActiveTabId,
  resolveActiveTabId,
} from "@/lib/tab-api";
import type { CopyOutcome, CopyProgress } from "@/lib/tab-copy";
import type { Tab } from "@/lib/tab-entry";
import type { RestorableTab, TabList } from "@/lib/tab-restore";

export type { Tab } from "@/lib/tab-entry";
export type { RestorableTab } from "@/lib/tab-restore";

/** Undo and restore live in a lazy chunk, fetched on the first close. */
const loadTabRestore = () => import("@/lib/tab-restore");
/** Copy to a new document, fetched when someone asks for a copy (#431). */
const loadTabCopy = () => import("@/lib/tab-copy");

export interface UseSyncedTabsReturn {
  ready: boolean;
  tabs: Tab[];
  activeTabId: string;
  canCreateTab: boolean;
  createTabLimitMessage: string;
  createTab: () => void;
  closeTab: (id: string) => void;
  closeAllTabs: () => void;
  restoreTabs: (tabs: readonly RestorableTab[]) => Promise<void>;
  /** Copies tab `id`'s content (`doc`) into a new tab and opens it. */
  copyToNewTab: (
    id: string,
    doc: Y.Doc,
    onProgress?: (progress: CopyProgress) => void,
  ) => Promise<CopyOutcome>;
  reorderTab: (id: string, targetIndex: number) => void;
  switchTab: (id: string) => void;
  updateTabTitle: (id: string, title: string) => void;
}

/**
 * The tab bar over the sandbox's `DocumentIndex`, the shared `global-tabs`
 * list. The index holds the list; this hook adds what is per-window: the
 * active tab (persisted locally), the title debounce, the tab cap,
 * confirmations and the Undo pill.
 */
export function useSyncedTabs(): UseSyncedTabsReturn {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState("");
  const [ready, setReady] = useState(false);
  const activeTabIdRef = useRef("");
  const indexRef = useRef<DocumentIndex | null>(null);
  const titleDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closingRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // Created here, once per mount: a factory in the effect's dependencies
    // (even a default parameter, which the minifier may inline as a new
    // function each render) would re-create the index on every render.
    const index = createGlobalTabsIndex();
    indexRef.current = index;

    // Runs synchronously inside Yjs transactions, so plain setState is used:
    // local mutations (e.g. dnd-kit onDragEnd) are already batched by React,
    // and flushSync here re-renders mid-transaction.
    const onIndex: DocumentIndexListener = (type, snapshot) => {
      const currentTabs = [...snapshot.items];
      setTabs(currentTabs);

      if (type === "load") {
        // Every (re)load re-reads this browser's stored choice.
        const validActive = resolveActiveTabId(
          currentTabs,
          loadActiveTabIdFromStorage(),
        );
        setActiveTabId(validActive);
        activeTabIdRef.current = validActive;
        persistActiveTabId(validActive);
        setReady(true);
        return;
      }

      const currentActive = activeTabIdRef.current;
      if (!currentActive) return;
      const validActive = resolveActiveTabId(currentTabs, currentActive);
      if (validActive === currentActive) return;
      activeTabIdRef.current = validActive;
      setActiveTabId(validActive);
      persistActiveTabId(validActive);
    };

    const unsubscribe = index.subscribe(onIndex);
    // An index that was ready before we subscribed (a reused session).
    const initial = index.snapshot();
    if (initial.ready) onIndex("load", initial);

    return () => {
      if (titleDebounceRef.current) {
        clearTimeout(titleDebounceRef.current);
        titleDebounceRef.current = null;
      }
      indexRef.current = null;
      unsubscribe();
      index.destroy();
      setReady(false);
    };
  }, []);

  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);

  const createTabLimitMessage = t(
    "tabs.limitReachedMax",
    "Maximum tabs reached ({max})",
    { max: MAX_TABS_PER_CLIENT },
  );

  const createTab = useCallback(() => {
    const index = indexRef.current;
    if (!index) return;
    const count = index.snapshot().items.length;
    if (count >= MAX_TABS_PER_CLIENT) return;
    const tab = index.create();
    if (!tab) return;
    trackEvent("tab_create", { tab_count: count + 1 });
    setActiveTabId(tab.id);
    persistActiveTabId(tab.id);
  }, []);

  // Stable for the hook's life: the lazy restore code reads the live index.
  const [tabList] = useState<TabList>(() => ({
    index: () => indexRef.current,
    activate: (id) => {
      activeTabIdRef.current = id;
      setActiveTabId(id);
      persistActiveTabId(id);
    },
    active: () => activeTabIdRef.current,
  }));

  const restoreTabs = useCallback(
    async (entries: readonly RestorableTab[]) =>
      (await loadTabRestore()).restoreTabs(tabList, entries),
    [tabList],
  );

  const copyToNewTab = useCallback(
    async (
      id: string,
      doc: Y.Doc,
      onProgress?: (progress: CopyProgress) => void,
    ): Promise<CopyOutcome> => {
      const { copyToNewTab: copy } = await loadTabCopy();
      // No title: the copy is listed as Untitled.
      const title =
        indexRef.current?.snapshot().items.find((tab) => tab.id === id)
          ?.title || undefined;
      return copy(tabList, { id, title, doc }, { onProgress });
    },
    [tabList],
  );

  const offerUndo = useCallback(
    async (closed: readonly RestorableTab[]) =>
      (await loadTabRestore()).offerUndo(tabList, closed),
    [tabList],
  );

  const closeTab = useCallback(
    async (id: string) => {
      if (closingRef.current) return;
      const index = indexRef.current;
      if (!index || id === PLAYGROUND_ID) return;
      const current = index.snapshot().items;
      if (current.length <= 1) return;
      const idx = current.findIndex((tab) => tab.id === id);
      if (idx < 0) return;

      closingRef.current = true;
      const { trashed } = await index.trash([id]).finally(() => {
        closingRef.current = false;
      });
      if (trashed.length === 0) {
        alert(t("tabs.closeFailed", "Could not close tab"));
        return;
      }

      const newActive =
        activeTabIdRef.current === id
          ? (current[idx === current.length - 1 ? idx - 1 : idx + 1]?.id ??
            current[0]?.id ??
            PLAYGROUND_ID)
          : activeTabIdRef.current;
      tabList.activate(newActive);
      await offerUndo(trashed);
    },
    [tabList, offerUndo],
  );

  const closeAllTabs = useCallback(async () => {
    if (closingRef.current) return;
    const index = indexRef.current;
    if (!index) return;
    const current = index.snapshot().items;
    const userTabs = current.filter((tab) => tab.id !== PLAYGROUND_ID);
    if (userTabs.length === 0) return;

    const count = userTabs.length;
    const confirmed = window.confirm(
      count === 1
        ? t("tabs.closeAllConfirmOne", "Close all {count} tab?", { count })
        : t("tabs.closeAllConfirmMany", "Close all {count} tabs?", { count }),
    );
    if (!confirmed) return;

    closingRef.current = true;
    const { trashed, failed } = await index
      .trash(userTabs.map((tab) => tab.id))
      .finally(() => {
        closingRef.current = false;
      });

    if (failed.length > 0) {
      const titles = current
        .filter((tab) => failed.includes(tab.id))
        .map((tab) => tab.title || t("tabs.untitled", "Untitled"))
        .join(", ");
      alert(t("tabs.closeFailedList", "Could not close: {titles}", { titles }));
    }
    if (trashed.length > 0) {
      trackEvent("tab_close_all", { closed_count: trashed.length });
    }

    const next = index.snapshot().items[0] ?? index.create();
    tabList.activate(next?.id ?? PLAYGROUND_ID);
    await offerUndo(trashed);
  }, [tabList, offerUndo]);

  const reorderTab = useCallback((id: string, targetIndex: number) => {
    indexRef.current?.move(id, targetIndex);
  }, []);

  const switchTab = useCallback((id: string) => {
    setActiveTabId(id);
    persistActiveTabId(id);
  }, []);

  const updateTabTitle = useCallback((id: string, title: string) => {
    if (!indexRef.current) return;
    if (titleDebounceRef.current) {
      clearTimeout(titleDebounceRef.current);
    }
    titleDebounceRef.current = setTimeout(() => {
      titleDebounceRef.current = null;
      indexRef.current?.rename(id, title);
    }, 300);
  }, []);

  return {
    ready,
    tabs,
    activeTabId,
    canCreateTab: tabs.length < MAX_TABS_PER_CLIENT,
    createTabLimitMessage,
    createTab,
    closeTab,
    closeAllTabs,
    restoreTabs,
    copyToNewTab,
    reorderTab,
    switchTab,
    updateTabTitle,
  };
}
