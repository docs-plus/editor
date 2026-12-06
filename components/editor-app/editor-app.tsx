"use client";

import dynamic from "next/dynamic";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { encodeStateAsUpdate } from "yjs";

import {
  AppSkeleton,
  SkeletonDocument,
  SkeletonEditorBody,
} from "@/components/app-skeleton";
import { useSandboxDocLinks } from "@/components/editor-app/use-sandbox-doc-links";
import { FindLoader } from "@/components/find/find-loader";
import { PageFrame } from "@/components/prefs/page-frame";
import { OfflineBanner } from "@/components/pwa/offline-banner";
import { provideOfflineCopies } from "@/components/settings/web/offline-copies";
import { ShortcutSheetLoader } from "@/components/shortcut-sheet/shortcut-sheet-loader";
import { TabBar } from "@/components/tab-bar";
import { SandboxPlaceChip } from "@/components/tab-bar/sandbox-place-chip";
import { useConnectionState } from "@/hooks/use-connection-state";
import { useSyncedTabs } from "@/hooks/use-synced-tabs";
import { trackEvent } from "@/lib/analytics";
import {
  acquireCollabSession,
  hasUnsyncedCollabChanges,
  liveSessionNames,
  releaseCollabSession,
  subscribeUnsyncedChanges,
} from "@/lib/collab-session";
import { pseudoLocaleAsked } from "@/lib/i18n/pseudo-request";
import { t } from "@/lib/i18n/t-core";
import { type SandboxCopy, setSandboxPlace } from "@/lib/library/sandbox-place";
import { clearOfflineData, OFFLINE_CACHE_ENABLED } from "@/lib/offline";

/**
 * Dev and CI only (languages design §3.12): `?lang=en-XA` or `?lang=ar-XB`
 * applies a pseudo-locale before the shell renders; a page that didn't ask
 * loads nothing. The flag is checked inline so a production build, where
 * it is never set, drops the import.
 */
const pseudoLocale: Promise<unknown> | null =
  process.env.NEXT_PUBLIC_PSEUDO_LOCALES === "1" &&
  typeof window !== "undefined" &&
  pseudoLocaleAsked()
    ? import("@/lib/i18n/pseudo-boot").then((boot) => boot.bootPseudoLocale())
    : null;

/** True once the requested pseudo-locale is applied. */
function usePseudoLocaleApplied(): boolean {
  // The same on the server and the client's first render: the shell shows
  // the skeleton until the tabs sync anyway.
  const [ready, setReady] = useState(pseudoLocale === null);
  useEffect(() => {
    let live = true;
    void pseudoLocale?.then(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

/**
 * Whether the shell may render. The flag is inlined, so a production
 * build keeps only `() => true` and drops the hook above.
 */
const usePseudoLocaleReady: () => boolean =
  process.env.NEXT_PUBLIC_PSEUDO_LOCALES === "1"
    ? usePseudoLocaleApplied
    : () => true;

/** How long the intro waits for the collab server before showing a notice. */
const UNREACHABLE_AFTER_MS = 10_000;

/**
 * The editor (Tiptap, ProseMirror, extensions, highlighting) is most of the
 * app's JavaScript. Loading it as its own chunk lets the page hydrate and
 * open the WebSocket first; the chunk downloads while the tab list syncs.
 */
const loadDocumentEditor = () =>
  Promise.all([
    // The sandbox wrapper: the editor, its DocSession and its status chip,
    // in one lazy chunk.
    import("@/components/editor-app/sandbox-document-editor"),
    // The page rules the first paint doesn't need: the editor waits for them.
    import("@/components/prefs/page-text-styles"),
  ]).then(([module, styles]) =>
    styles.ready().then(() => module.SandboxDocumentEditor),
  );

const DocumentEditor = dynamic(loadDocumentEditor, {
  ssr: false,
  loading: () => (
    <SkeletonEditorBody>
      <SkeletonDocument />
    </SkeletonEditorBody>
  ),
});

function confirmUnload(event: BeforeUnloadEvent): void {
  event.preventDefault();
  event.returnValue = ""; // Safari and older Chromium
}

/**
 * Asks before closing or reloading while edits have not reached the server.
 * The listener exists only while they are pending, so the page stays
 * eligible for the back/forward cache, and no React state changes per
 * keystroke (each edit is pending until the server acknowledges it).
 */
function useUnsyncedChangesGuard(): void {
  useEffect(() => {
    let guarded = false;
    const update = () => {
      const unsynced = hasUnsyncedCollabChanges();
      if (unsynced === guarded) return;
      guarded = unsynced;
      if (unsynced) window.addEventListener("beforeunload", confirmUnload);
      else window.removeEventListener("beforeunload", confirmUnload);
    };
    const unsubscribe = subscribeUnsyncedChanges(update);
    update();
    return () => {
      unsubscribe();
      window.removeEventListener("beforeunload", confirmUnload);
    };
  }, []);
}

interface EditorAppProps {
  /** Server-rendered content shown until the synced tabs are ready. */
  intro: ReactNode;
}

/**
 * Presence (P4.7) lands dark, outside the editor chunk. The `import()` sits
 * inside inline `process.env` checks, so a production build without
 * `NEXT_PUBLIC_PRESENCE=1` drops the import and its chunk entirely (a
 * static import would keep them in the module graph). In development the
 * mount loads only for a test that asks (`window.__TINYDOCY_PRESENCE`).
 */
const LazyPresence =
  process.env.NEXT_PUBLIC_PRESENCE === "1" ||
  process.env.NODE_ENV !== "production"
    ? lazy(() =>
        import("@/components/presence/presence-mount").then((module) => ({
          default: module.PresenceMount,
        })),
      )
    : null;

export function EditorApp({ intro }: EditorAppProps) {
  const {
    ready: tabsReady,
    tabs,
    activeTabId,
    canCreateTab,
    createTabLimitMessage,
    createTab,
    closeTab,
    closeAllTabs,
    restoreTabs,
    copyToNewTab,
    reorderTab,
    switchTab,
    updateTabTitle,
  } = useSyncedTabs();
  const ready = usePseudoLocaleReady() && tabsReady;
  // `?doc=` links: on load and when followed in a document (§4.8).
  const linkHost = useSandboxDocLinks({
    ready: tabsReady,
    tabs,
    activeTabId,
    switchTab,
  });

  const [playgroundRegenerateTrigger, setPlaygroundRegenerateTrigger] =
    useState(0);
  const [unreachable, setUnreachable] = useState(false);
  useUnsyncedChangesGuard();

  const connection = useConnectionState();
  const offline = connection === "offline";
  const [bannerDismissed, setBannerDismissed] = useState(false);
  // A dismissal lasts until the connection is back.
  useEffect(() => {
    if (connection === "online") setBannerDismissed(false);
  }, [connection]);

  const handlePlaygroundRegenerate = useCallback(() => {
    setPlaygroundRegenerateTrigger((count) => count + 1);
    trackEvent("playground_regenerate", {});
  }, []);

  useEffect(() => {
    void loadDocumentEditor();
  }, []);

  // Settings › Privacy's Offline copies (W13) are the sandbox's own.
  useEffect(() => {
    provideOfflineCopies({
      enabled: OFFLINE_CACHE_ENABLED,
      clear: () => clearOfflineData(liveSessionNames()),
    });
    return () => provideOfflineCopies(null);
  }, []);

  // W5's place, Public: the strip's chip, and on phones the Aa sheet's
  // place row (M21), which reads it from `setSandboxPlace`.
  const openTab = useRef({ activeTabId, tabs });
  useEffect(() => {
    openTab.current = { activeTabId, tabs };
  }, [activeTabId, tabs]);
  const getCopy = useCallback((): SandboxCopy | null => {
    const { activeTabId: id, tabs: list } = openTab.current;
    // The open tab's Y.Doc, held while encoding (§5.2 step 1).
    const session = acquireCollabSession(id);
    try {
      return {
        state: encodeStateAsUpdate(session.doc),
        title: list.find((tab) => tab.id === id)?.title ?? "",
      };
    } finally {
      releaseCollabSession(id);
    }
  }, []);
  useEffect(
    () =>
      process.env.NEXT_PUBLIC_LIBRARY === "1"
        ? setSandboxPlace({ getCopy })
        : undefined,
    [getCopy],
  );

  useEffect(() => {
    if (ready) {
      trackEvent("editor_ready", {});
      return;
    }
    const timer = setTimeout(() => setUnreachable(true), UNREACHABLE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  if (!ready) {
    return (
      <>
        <AppSkeleton>{intro}</AppSkeleton>
        {offline ? (
          <p
            role="status"
            className="site-intro-offline site-intro-offline-muted"
          >
            {t(
              "pwa.offline.intro",
              "You're offline. TinyDocy opens your documents when you reconnect.",
            )}
          </p>
        ) : (
          unreachable && (
            <p role="alert" className="site-intro-offline">
              {t(
                "pwa.unreachable",
                "Can't reach the collaboration server. Check your connection and reload.",
              )}
            </p>
          )
        )}
      </>
    );
  }

  return (
    <div className="app-shell">
      <TabBar
        tabs={tabs}
        activeTabId={activeTabId}
        canCreateTab={canCreateTab}
        createTabLimitMessage={createTabLimitMessage}
        offline={offline}
        onSwitch={switchTab}
        onCreate={createTab}
        onClose={closeTab}
        onCloseAll={closeAllTabs}
        onRestore={restoreTabs}
        onReorder={reorderTab}
        onPlaygroundRegenerate={handlePlaygroundRegenerate}
        // W5: the Public chip and My documents, only with the library on.
        // The flag is checked inline, so a build without it drops both.
        trailing={
          <>
            {process.env.NEXT_PUBLIC_LIBRARY === "1" ? (
              <SandboxPlaceChip getCopy={getCopy} />
            ) : null}
            {LazyPresence ? (
              <Suspense fallback={null}>
                <LazyPresence />
              </Suspense>
            ) : null}
          </>
        }
      />
      {offline && !bannerDismissed && (
        <OfflineBanner onDismiss={() => setBannerDismissed(true)} />
      )}
      <PageFrame>
        {({ readOnly, outlineOverlay }) => (
          <DocumentEditor
            key={activeTabId}
            documentId={activeTabId}
            onTitleChange={(title) => updateTabTitle(activeTabId, title)}
            playgroundRegenerateTrigger={playgroundRegenerateTrigger}
            onPlaygroundRegenerate={handlePlaygroundRegenerate}
            readOnly={readOnly}
            readOnlyReason={readOnly ? "reading" : null}
            outlineOverlay={outlineOverlay}
            onCopyToNewDocument={copyToNewTab}
            linkHost={linkHost}
          />
        )}
      </PageFrame>
      {/* P2.11: ⌘F and the lazy find bar, outside the editor chunk. The
          check is `FIND_ENABLED` inlined here, so a build with Find off
          leaves the loader out (an imported constant would not). */}
      {process.env.NEXT_PUBLIC_FIND !== "0" ? <FindLoader /> : null}
      <ShortcutSheetLoader target="web" />
    </div>
  );
}
