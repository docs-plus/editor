"use client";

import type { Editor } from "@tiptap/core";
import dynamic from "next/dynamic";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { encodeStateAsUpdate } from "yjs";

import {
  AppSkeleton,
  SkeletonDocument,
  SkeletonEditorBody,
} from "@/components/app-skeleton";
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
import { DOC_LINK_LANDING_KEY } from "@/lib/constants";
import { pseudoLocaleAsked } from "@/lib/i18n/pseudo-request";
import { t } from "@/lib/i18n/t-core";
import { type SandboxCopy, setSandboxPlace } from "@/lib/library/sandbox-place";
import type { LinkHost } from "@/lib/links/link-host-types";
import { clearOfflineData, OFFLINE_CACHE_ENABLED } from "@/lib/offline";
import {
  parseSandboxDocLink,
  readLandingLink,
  type SandboxDocTarget,
} from "@/lib/sandbox-doc-link";
import { POINTER_SCROLL_TAKEOVER_EVENTS } from "@/lib/scroll-takeover";
import type { Tab } from "@/lib/tab-entry";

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

// `?doc=` links live in this file rather than a module of their own:
// Turbopack widens every module id by a digit once the build's module
// count passes a threshold, and on `main` at 80fec89 one more module did
// (+623 B gz on the editor group, #497).
/** How long a heading jump waits for the target's first server sync. */
const LANDING_SYNC_TIMEOUT_MS = 10_000;

/**
 * The reader's own input while a jump waits: they chose where to be, so
 * the jump is dropped (the editor is editable from the device copy before
 * the server sync).
 */
const READER_INPUT_EVENTS = [...POINTER_SCROLL_TAKEOVER_EVENTS, "keydown"];

/** Marks `docId` as opened by a link at a heading (the chip's check). */
function markLanding(docId: string | null): void {
  const { dataset } = document.documentElement;
  if (docId) dataset[DOC_LINK_LANDING_KEY] = docId;
  else delete dataset[DOC_LINK_LANDING_KEY];
}

interface SandboxDocLinksOptions {
  /** The shared tab list has synced. */
  ready: boolean;
  tabs: readonly Tab[];
  activeTabId: string;
  /** What a tab click runs. */
  switchTab: (id: string) => void;
}

/** A heading jump waiting for its document's editor; new per request. */
interface PendingHeading {
  readonly docId: string;
  readonly headingId: string;
}

type EditorDom = HTMLElement & { editor?: Editor };

/**
 * The open tab's live editor, once it has synced with the server (or at
 * all, with `synced` false). Called after the commit that shows the
 * target's tab, so the editor in the shell is that tab's.
 */
function mountedEditor(synced: boolean): Editor | null {
  const content = document.querySelector<HTMLElement>(
    ".app-shell .document-editor-content",
  );
  if (!content || (synced && content.dataset.serverSynced !== "true")) {
    return null;
  }
  const editor = content.querySelector<EditorDom>(".ProseMirror")?.editor;
  return editor && !editor.isDestroyed ? editor : null;
}

/**
 * Goes to the heading the way an outline pick does (`goToHeading`: caret
 * at its end, scrolled to the top a frame later). `goToHeading` comes from
 * the editor's own lazy module, already loaded once an editor is mounted,
 * so this chunk never imports editor code. A heading that isn't there
 * leaves the document where it opened, at its top.
 */
async function landAt(editor: Editor, headingId: string): Promise<void> {
  const { goToHeading } = await import(
    "@/components/editor-app/sandbox-document-editor"
  );
  if (!editor.isDestroyed) goToHeading(editor, headingId, "start");
}

/**
 * `?doc=<id>#<heading>` links in the sandbox (search-linking §4.8). On
 * load, once the tab list has synced, a listed document becomes the
 * active tab (as a tab click would make it) and `doc` and the fragment
 * leave the URL; an id that isn't listed is ignored. The heading jump
 * waits for the target's server sync and is dropped at the reader's
 * first input or another tab. The returned link
 * host's `navigate` opens such a link in place when it is followed in a
 * document; any other link, and Mod- or middle-click, opens a new browser
 * tab as the Hyperlink default does. Keep the returned object: it is
 * stable for the hook's life.
 */
function useSandboxDocLinks({
  ready,
  tabs,
  activeTabId,
  switchTab,
}: SandboxDocLinksOptions): LinkHost {
  const [pending, setPending] = useState<PendingHeading | null>(null);
  /** The document a link opened at a heading, for that visit. */
  const [landed, setLanded] = useState<string | null>(null);

  // Read by `open`, which a followed link calls from outside React.
  const latest = useRef({ tabs, switchTab });
  useEffect(() => {
    latest.current = { tabs, switchTab };
  }, [tabs, switchTab]);

  // Never creates, reopens or restores: only a listed tab opens.
  const open = useCallback((target: SandboxDocTarget) => {
    const current = latest.current;
    if (!current.tabs.some((tab) => tab.id === target.docId)) return;
    current.switchTab(target.docId);
    setLanded(target.headingId ? target.docId : null);
    setPending(
      target.headingId
        ? { docId: target.docId, headingId: target.headingId }
        : null,
    );
  }, []);

  // Read in an effect (no hydration mismatch), after the list syncs.
  useEffect(() => {
    if (!ready) return;
    const link = readLandingLink(window.location.href, window.location.origin);
    if (!link) return;
    window.history.replaceState(window.history.state, "", link.cleanPath);
    if (link.target) open(link.target);
  }, [ready, open]);

  // The landing lasts for the target's visit: another tab ends it. Set in
  // the commit that shows the target, before its Continue chip (loaded
  // when the page idles) decides.
  useEffect(() => {
    if (landed && landed !== activeTabId) setLanded(null);
  }, [landed, activeTabId]);
  useEffect(() => {
    markLanding(landed);
    return () => markLanding(null);
  }, [landed]);

  useEffect(() => {
    if (!pending) return;
    // Another tab was picked before the target's editor came.
    if (pending.docId !== activeTabId) {
      setPending(null);
      return;
    }
    const deadline = performance.now() + LANDING_SYNC_TIMEOUT_MS;
    let frame = 0;
    const check = () => {
      // Past the deadline (offline), the device copy is all there is.
      const late = performance.now() > deadline;
      const editor = mountedEditor(!late);
      if (editor || late) {
        setPending(null);
        if (editor) void landAt(editor, pending.headingId);
        return;
      }
      frame = requestAnimationFrame(check);
    };
    const cancel = () => setPending(null);
    const listen = { capture: true, passive: true };
    for (const type of READER_INPUT_EVENTS) {
      window.addEventListener(type, cancel, listen);
    }
    check();
    return () => {
      cancelAnimationFrame(frame);
      for (const type of READER_INPUT_EVENTS) {
        window.removeEventListener(type, cancel, listen);
      }
    };
  }, [pending, activeTabId]);

  return useMemo<LinkHost>(
    () => ({
      navigate: (href, { newTab }) => {
        const target = newTab
          ? null
          : parseSandboxDocLink(href, window.location.origin);
        if (target) open(target);
        // The Hyperlink default, which this option replaces.
        else window.open(href, "_blank", "noopener,noreferrer");
      },
    }),
    [open],
  );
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
