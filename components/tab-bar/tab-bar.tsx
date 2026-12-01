"use client";

import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  type SensorDescriptor,
  type SensorOptions,
} from "@dnd-kit/core";
import { restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import {
  horizontalListSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { offlineTabActionHint } from "@/components/pwa/offline-banner";
import type { RecentlyClosedMenuProps } from "@/components/tab-bar/recently-closed-menu";
import { TabContent } from "@/components/tab-bar/tab-content";
import type { RestorableTab } from "@/hooks/use-synced-tabs";
import { matchTabBarShortcut } from "@/lib/app-shortcuts";
import { PLAYGROUND_ID } from "@/lib/constants";
import {
  dndInstructions,
  dndSortableAttributes,
} from "@/lib/i18n/registry-labels";
import { t } from "@/lib/i18n/t-core";
import {
  CloseIcon,
  FileTextIcon,
  FlaskConicalIcon,
  GripVerticalIcon,
  HistoryIcon,
  PanelLeftCloseIcon,
  PlusIcon,
  RefreshCwIcon,
} from "@/lib/icons";
import { pressToDragSensor } from "@/lib/press-drag-sensor";
import type { Tab } from "@/lib/tab-entry";
import "./tab-bar.scss";

// The menu loads through the lazy restore chunk (fetched when the button
// is hovered or focused), so first load carries only the button.
const loadRecentlyClosedMenu = () =>
  import("@/lib/tab-restore").then((m) => m.loadRecentlyClosedMenu());

interface TabBarProps {
  tabs: Tab[];
  activeTabId: string;
  canCreateTab?: boolean;
  createTabLimitMessage?: string;
  /** Creating and closing tabs need the server; both are disabled offline. */
  offline?: boolean;
  onSwitch: (id: string) => void;
  onCreate: () => void;
  onClose: (id: string) => void;
  onCloseAll: () => void;
  onReorder: (id: string, targetIndex: number) => void;
  /** Restores tabs picked from Recently closed. */
  onRestore: (tabs: readonly RestorableTab[]) => void;
  onPlaygroundRegenerate?: () => void;
  /**
   * At the row's end: the Public chip and My documents (W5), then the
   * presence avatar row (P4.7), each when it's on.
   */
  trailing?: ReactNode;
}

/** History button and its lazy Recently closed menu. Needs the server. */
function RecentlyClosedButton({
  offline,
  onRestore,
}: {
  offline: boolean;
  onRestore: TabBarProps["onRestore"];
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [Menu, setMenu] = useState<ComponentType<RecentlyClosedMenuProps>>();
  const prefetch = () => {
    if (!Menu) loadRecentlyClosedMenu().then((menu) => setMenu(() => menu));
  };
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tab-bar-recently-closed"
        onClick={() => {
          prefetch();
          setOpen((current) => !current);
        }}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        disabled={offline}
        aria-label={t("tabs.recentlyClosed", "Recently closed")}
        aria-haspopup="menu"
        aria-expanded={open}
        title={
          offline
            ? offlineTabActionHint()
            : t("tabs.recentlyClosed", "Recently closed")
        }
      >
        <HistoryIcon size={14} />
      </button>
      {Menu ? (
        <Menu
          open={open && !offline}
          onOpenChange={setOpen}
          anchorRef={buttonRef}
          onRestore={onRestore}
        />
      ) : null}
    </>
  );
}

/** The shortcut shown in the New tab button's name. */
const NEW_TAB_SHORTCUT = "⌘T";

const newTabWithShortcut = () =>
  t("tabs.newTab", "New tab ({shortcut})", { shortcut: NEW_TAB_SHORTCUT });

function newTabLabel(canCreateTab: boolean, offline: boolean): string {
  if (offline) return t("tabs.newTabOffline", "New tab (offline)");
  return canCreateTab
    ? newTabWithShortcut()
    : t("tabs.newTabLimit", "New tab (limit reached)");
}

function newTabTitle(
  canCreateTab: boolean,
  offline: boolean,
  limitMessage: string,
): string {
  if (offline) return offlineTabActionHint();
  return canCreateTab ? newTabWithShortcut() : limitMessage;
}

function SortableTab({
  tab,
  isActive,
  tabsLength,
  offline,
  onSwitch,
  onClose,
}: {
  tab: Tab;
  isActive: boolean;
  tabsLength: number;
  offline: boolean;
  onSwitch: (id: string) => void;
  onClose: (id: string) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: tab.id,
    attributes: dndSortableAttributes(),
  });
  const title = tab.title || t("tabs.untitled", "Untitled");

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`tab-bar-tab-wrapper ${isDragging ? "tab-bar-tab-wrapper--dragging" : ""}`}
      data-tab-id={tab.id}
    >
      <TabContent
        isActive={isActive}
        title={title}
        onSwitch={() => onSwitch(tab.id)}
        onAuxClick={(e) => {
          if (e.button === 1 && tabsLength > 1 && !offline) {
            e.preventDefault();
            onClose(tab.id);
          }
        }}
        leadingSlot={
          <span
            className="tab-bar-tab-drag-handle"
            {...attributes}
            {...listeners}
            aria-hidden
          >
            <GripVerticalIcon size={12} />
          </span>
        }
        icon={<FileTextIcon size={14} />}
        trailingSlot={
          tabsLength > 1 ? (
            <button
              type="button"
              tabIndex={-1}
              aria-label={t("tabs.closeTab", "Close {title}", { title })}
              title={offline ? offlineTabActionHint() : undefined}
              disabled={offline}
              className="tab-bar-tab-close"
              onClick={(e) => {
                e.stopPropagation();
                onClose(tab.id);
              }}
            >
              <CloseIcon size={12} />
            </button>
          ) : undefined
        }
      />
    </div>
  );
}

export function TabBar({
  tabs,
  activeTabId,
  canCreateTab = true,
  createTabLimitMessage,
  offline = false,
  onSwitch,
  onCreate,
  onClose,
  onCloseAll,
  onReorder,
  onRestore,
  onPlaygroundRegenerate,
  trailing,
}: TabBarProps) {
  // Touch organise (phones and tablets §4.2, §5.4, M22; dark by default):
  // a finger reorders a tab only after a 250 ms press within 5 px
  // (`pressToDragSensor`), a mouse after 8 px. Chosen at build time, so a
  // build without the flag keeps the plain `PointerSensor`.
  const sensors = useMemo<SensorDescriptor<SensorOptions>[]>(
    () => [
      {
        sensor:
          process.env.NEXT_PUBLIC_TOUCH_ORGANISE === "1"
            ? pressToDragSensor()
            : PointerSensor,
        options: { activationConstraint: { distance: 8 } },
      },
      {
        sensor: KeyboardSensor,
        options: { coordinateGetter: sortableKeyboardCoordinates },
      },
    ],
    [],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const current = tabs;
      const oldIndex = current.findIndex((tab) => tab.id === active.id);
      const newIndex = current.findIndex((tab) => tab.id === over.id);
      if (
        oldIndex < 0 ||
        newIndex < 0 ||
        oldIndex === newIndex ||
        active.id === PLAYGROUND_ID
      )
        return;
      onReorder(active.id as string, newIndex);
    },
    [tabs, onReorder],
  );

  const handleKeyboard = useCallback(
    (e: KeyboardEvent) => {
      const command = matchTabBarShortcut(e);
      if (!command) return;
      e.preventDefault();
      const idx = tabs.findIndex((tab) => tab.id === activeTabId);
      switch (command) {
        case "newTab":
          if (canCreateTab && !offline) onCreate();
          break;
        case "closeTab":
          if (!offline && tabs.length > 1 && activeTabId !== PLAYGROUND_ID)
            onClose(activeTabId);
          break;
        case "previousTab":
          if (idx > 0) onSwitch(tabs[idx - 1].id);
          break;
        case "nextTab":
          if (idx < tabs.length - 1) onSwitch(tabs[idx + 1].id);
          break;
      }
    },
    [tabs, activeTabId, canCreateTab, offline, onCreate, onClose, onSwitch],
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyboard);
    return () => window.removeEventListener("keydown", handleKeyboard);
  }, [handleKeyboard]);

  const userTabs = tabs.filter((tab) => tab.id !== PLAYGROUND_ID);
  const userTabIds = userTabs.map((tab) => tab.id);
  const playgroundTab = tabs.find((tab) => tab.id === PLAYGROUND_ID);

  return (
    <div
      className="tab-bar"
      role="tablist"
      aria-label={t("tabs.list", "Document tabs")}
      data-nosnippet
    >
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToHorizontalAxis]}
        onDragEnd={handleDragEnd}
        accessibility={{ screenReaderInstructions: dndInstructions() }}
      >
        <div className="tab-bar-tabs">
          {playgroundTab && (
            <>
              <div className="tab-bar-tab-wrapper" data-tab-id={PLAYGROUND_ID}>
                <TabContent
                  isActive={activeTabId === PLAYGROUND_ID}
                  title={
                    playgroundTab.title || t("tabs.playground", "Playground")
                  }
                  onSwitch={() => onSwitch(PLAYGROUND_ID)}
                  tabClassName="tab-bar-tab--playground"
                  icon={<FlaskConicalIcon size={14} />}
                  trailingSlot={
                    onPlaygroundRegenerate ? (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={t("tabs.regenerate", "Regenerate content")}
                        title={t("tabs.regenerate", "Regenerate content")}
                        className="tab-bar-tab-regenerate"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPlaygroundRegenerate();
                        }}
                      >
                        <RefreshCwIcon size={12} />
                      </button>
                    ) : undefined
                  }
                />
              </div>
              {userTabs.length > 0 && <div className="tab-bar-divider" />}
            </>
          )}
          <SortableContext
            items={userTabIds}
            strategy={horizontalListSortingStrategy}
          >
            {userTabs.map((tab) => (
              <SortableTab
                key={tab.id}
                tab={tab}
                isActive={tab.id === activeTabId}
                tabsLength={tabs.length}
                offline={offline}
                onSwitch={onSwitch}
                onClose={onClose}
              />
            ))}
          </SortableContext>
        </div>
        <button
          type="button"
          className="tab-bar-new"
          onClick={onCreate}
          disabled={!canCreateTab || offline}
          aria-label={newTabLabel(canCreateTab, offline)}
          title={newTabTitle(
            canCreateTab,
            offline,
            createTabLimitMessage ??
              t("tabs.limitReached", "Maximum tabs reached"),
          )}
        >
          <PlusIcon size={14} />
        </button>
        <button
          type="button"
          className="tab-bar-close-all"
          onClick={onCloseAll}
          disabled={userTabs.length === 0 || offline}
          aria-label={t("tabs.closeAll", "Close all tabs")}
          title={
            offline
              ? offlineTabActionHint()
              : t("tabs.closeAll", "Close all tabs")
          }
        >
          <PanelLeftCloseIcon size={14} />
        </button>
        <RecentlyClosedButton offline={offline} onRestore={onRestore} />
        {trailing}
      </DndContext>
    </div>
  );
}
