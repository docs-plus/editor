"use client";

/**
 * The web library's composition root (web library §7.3, W4–W5), as
 * `DesktopRoot` is desktop's: it creates the library connection,
 * `IdbDocStore`, `IdbDocumentIndex`, the writer-lease session (W3) and
 * `BrowserShell` inside the component, provides the `DocSession`, and
 * prefetches the editor chunk at mount. It never imports `collab-session`,
 * the sandbox's tab list, its connection state, the offline cache or
 * analytics (the import-boundary test), so the page opens no socket.
 *
 * The shell is the shared `components/library` UI (W-D7): the files
 * sidebar, lists, Trash, tags and Quick Open, under "My documents" with
 * a link to the public sandbox (§5.1), and the **This browser** chip.
 *
 * The open document or list lives in `history.state` (`doc`, `place`),
 * never in the URL (§5.3): reload, Back and Forward work, and a copied
 * address is only the library home. A new tab gets its document through
 * `window.name`, which a URL never carries.
 *
 * On a phone (below 768 px, M21) the shell is one thing at a time: a list
 * home with a drawer, a back button, sheets and a floating New button
 * (`phone-shell.tsx`). The sidebar docks only when the window fits it and
 * the page card (`useLibraryLayout`, phones and tablets §4.3).
 */
import "./library-web.css";
// The page rules the first paint doesn't need; this root is a lazy chunk.
import "@/components/prefs/page-text-styles";

import dynamic from "next/dynamic";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { SkeletonDocument } from "@/components/app-skeleton";
import type { DocumentComments } from "@/components/document-editor/comments-mount";
import type { ImageStoreHost } from "@/components/document-editor/image-store-host";
import type { DeleteLibraryResult } from "@/components/library/delete-library-dialog";
import { LeaseBanner } from "@/components/library/lease-banner";
import {
  type LibraryPlace,
  LibraryProvider,
  useLibrary,
} from "@/components/library/library-context";
import { LibraryList, placeTitle } from "@/components/library/library-list";
import { LibrarySidebar } from "@/components/library/library-sidebar";
import { PageFrame } from "@/components/prefs/page-frame";
import { StatusPill } from "@/components/smart-toolbar/status-pill";
import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import {
  recountStoredStates,
  withPendingRefs,
} from "@/lib/assets/asset-recount";
import { pseudoLocaleAsked } from "@/lib/i18n/pseudo-request";
import { ExternalLinkIcon, PanelLeftIcon, ShareIcon } from "@/lib/icons";
import {
  RECEIVE_WINDOW_NAME,
  sandboxOrigin,
} from "@/lib/library/copy-protocol";
import { isQuickOpenKey, type OpenTarget } from "@/lib/library/library-keys";
import { listPlaceKey } from "@/lib/library/list-view";
import { LIBRARY_PATH, SANDBOX_HREF } from "@/lib/library/surface";
import { entryTitle } from "@/lib/library/tree-rows";
import type { DocHandle } from "@/lib/platform/doc-session";
import { DocSessionProvider } from "@/lib/platform/doc-session-context";
import type { DocStore } from "@/lib/platform/doc-store";
import { describeDoc, setTitleText } from "@/lib/platform/doc-title";
import { BrowserShell } from "@/lib/platform/web/library/browser-shell";
import { IdbBlobStore } from "@/lib/platform/web/library/idb-blob-store";
import { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import { IdbDocumentIndex } from "@/lib/platform/web/library/idb-document-index";
import {
  dismissIosCard,
  readIosCardDismissed,
} from "@/lib/platform/web/library/install-meta";
import {
  type LibraryDb,
  type LibraryEvent,
  openLibraryDb,
} from "@/lib/platform/web/library/library-db";
import type { LibrarySharing } from "@/lib/platform/web/library/library-sharing";
import {
  inAppBrowserCopy,
  showAndroidInstall,
  showIosFirstRunCard,
} from "@/lib/platform/web/library/phone-storage";
import {
  convertCopy,
  type ReceivedCopy,
  receiveCopy,
  storeCopy,
} from "@/lib/platform/web/library/receive-copy";
import { detectEngine } from "@/lib/platform/web/library/storage-health";
import {
  browserJournalStorage,
  createIndexJournal,
  createUnloadJournal,
} from "@/lib/platform/web/library/unload-journal";
import {
  createWebDocSession,
  type WebDocSession,
} from "@/lib/platform/web/library/web-doc-session";
import { withMaintenance } from "@/lib/platform/web/library/web-lease";
import { cycleRegion, trackRegionFocus } from "@/lib/region-focus";
import { takeJoinFragment } from "@/lib/sharing/join-address";
import { type JoinTarget, readJoinFragment } from "@/lib/sharing/library-join";
import { LINK_PROBLEM_COPY } from "@/lib/sharing/link";
import { isMac } from "@/lib/shortcuts";
import { browserLocks } from "@/lib/web-locks";

import { useBackupFolder } from "./backup-folder-ui";
import {
  ExportPill,
  prefetchExport,
  ReminderPill,
  useBackupReminder,
  useExportAll,
  useFirstRunNudge,
} from "./backup-ui";
import { BrowserChip } from "./browser-chip";
import { CopyDialog } from "./copy-dialog";
import { forgetPurged } from "./forget-purged";
import { LibraryProblem, type ProblemKind } from "./library-problem";
import {
  InAppBanner,
  InstallStepsSheet,
  IosFirstRunCard,
  installApp,
  useAppInstalledPersist,
  useInstallPrompt,
} from "./phone-install";
import { currentPhonePlatform } from "./phone-platform";
import {
  DrawerHead,
  DrawerStorageRow,
  NewFab,
  PhoneHeader,
  PhoneHome,
  PhonePlace,
  PhoneTrash,
  RenameSheet,
  StorageSheet,
} from "./phone-shell";
import { isStandalone } from "./standalone";
import {
  deleteThisLibrary,
  type StorageHealth,
  StorageNotices,
  useStorageHealth,
} from "./storage-health-ui";
import { useLibraryLayout } from "./use-library-layout";

/**
 * Dev and CI only (languages design §3.12), as the sandbox does:
 * `?lang=en-XA` or `?lang=ar-XB` applies a pseudo-locale (`<html lang
 * dir>`) before the library renders. The flag is inlined, so a build
 * without it drops the import.
 */
const pseudoLocale: Promise<unknown> | null =
  process.env.NEXT_PUBLIC_PSEUDO_LOCALES === "1" && pseudoLocaleAsked()
    ? import("@/lib/i18n/pseudo-boot").then((boot) => boot.bootPseudoLocale())
    : null;

const DocumentEditor = dynamic(
  () =>
    import("@/components/document-editor/document-editor").then(
      (module) => module.DocumentEditor,
    ),
  { ssr: false, loading: () => <SkeletonDocument /> },
);

/** Send a copy (M24) loads when it opens. */
const SendCopySheet = dynamic(
  () => import("./send-copy-sheet").then((module) => module.SendCopySheet),
  { ssr: false },
);

/**
 * Sharing from My documents (W10): one lazy chunk, and nothing at all in a
 * build without `NEXT_PUBLIC_LIBRARY_SHARING=1` (the check is inlined).
 */
const LibraryShare =
  process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1"
    ? dynamic(
        () =>
          import("./share/library-share").then((module) => module.LibraryShare),
        { ssr: false },
      )
    : () => null;

const LibraryJoin =
  process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1"
    ? dynamic(
        () =>
          import("./share/library-share").then((module) => module.LibraryJoin),
        { ssr: false },
      )
    : () => null;

const LibraryStopWithKey =
  process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1"
    ? dynamic(
        () =>
          import("./share/library-share").then(
            (module) => module.LibraryStopWithKey,
          ),
        { ssr: false },
      )
    : () => null;

/** W7's import dialog loads when it opens. */
const ImportDialog = dynamic(
  () => import("./import-dialog").then((module) => module.ImportDialog),
  { ssr: false },
);

/** W6's storage card, banners and delete dialog load when first shown. */
const InstalledSafariEmpty = dynamic(
  () =>
    import("./storage-banners").then((module) => module.InstalledSafariEmpty),
  { ssr: false },
);
const LibraryRemoved = dynamic(
  () => import("./storage-banners").then((module) => module.LibraryRemoved),
  { ssr: false },
);
const StorageCard = dynamic(
  () => import("./storage-card").then((module) => module.StorageCard),
  { ssr: false },
);
const DeleteLibraryDialog = dynamic(
  () =>
    import("@/components/library/delete-library-dialog").then(
      (module) => module.DeleteLibraryDialog,
    ),
  { ssr: false },
);

/** A new tab's document, passed as its `window.name` (never a URL). */
const OPEN_NAME = "tinydocy-doc:";

/** A document id as `crypto.randomUUID()` makes them (§5.3). */
const DOC_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type View =
  | { kind: "doc"; id: string }
  | { kind: "place"; place: LibraryPlace }
  | { kind: "invalid" }
  | { kind: "home" };

const PLACE_KINDS = new Set([
  "recent",
  "pinned",
  "library",
  "trash",
  "folder",
  "tag",
]);

function isPlace(value: unknown): value is LibraryPlace {
  const place = value as { kind?: unknown; id?: unknown } | null;
  if (!place || typeof place.kind !== "string" || !PLACE_KINDS.has(place.kind))
    return false;
  const needsId = place.kind === "folder" || place.kind === "tag";
  return !needsId || typeof place.id === "string";
}

/** The view in `history.state`; anything malformed is `invalid`. */
function viewFromHistory(): View {
  const state = history.state as { doc?: unknown; place?: unknown } | null;
  if (state?.doc !== undefined) {
    return typeof state.doc === "string" && DOC_ID.test(state.doc)
      ? { kind: "doc", id: state.doc }
      : { kind: "invalid" };
  }
  if (isPlace(state?.place)) return { kind: "place", place: state.place };
  return { kind: "home" };
}

/** How many of our entries sit below this one (`libDepth`): Back can pop. */
function historyDepth(): number {
  const depth = (history.state as { libDepth?: unknown } | null)?.libDepth;
  return typeof depth === "number" && depth > 0 ? depth : 0;
}

/** `view` as history state, keeping the router's keys. */
function stateFor(view: View, depth: number): Record<string, unknown> {
  const {
    doc: _doc,
    place: _place,
    libDepth: _depth,
    ...router
  } = (history.state ?? {}) as {
    doc?: unknown;
    place?: unknown;
    libDepth?: unknown;
  };
  const base = depth > 0 ? { ...router, libDepth: depth } : router;
  return view.kind === "doc"
    ? { ...base, doc: view.id }
    : view.kind === "place"
      ? { ...base, place: view.place }
      : base;
}

/** Writes `view` into a new history entry, keeping the router's keys. */
function pushView(view: View): void {
  // No URL argument: the App Router then treats it as state, not a
  // navigation, and keeps our keys beside its own.
  history.pushState(stateFor(view, historyDepth() + 1), "");
}

/** Replaces this entry's view (a Back with nothing of ours below it). */
function replaceView(view: View): void {
  history.replaceState(stateFor(view, historyDepth()), "");
}

/** A document handed over by the tab that opened this one (`window.name`). */
function takeOpenedDoc(): void {
  if (!window.name.startsWith(OPEN_NAME)) return;
  const id = window.name.slice(OPEN_NAME.length);
  window.name = "";
  if (DOC_ID.test(id)) history.replaceState({ ...history.state, doc: id }, "");
}

type Library = {
  db: LibraryDb;
  session: WebDocSession;
  index: IdbDocumentIndex;
  /**
   * The image store host for the editor (W11), one object for its life.
   * Null until its lazy chunk (the editor's media kit) arrives: the
   * sidebar never waits for editor code.
   */
  images: ImageStoreHost | null | "failed";
  /** The tab's content store (appends note their title in the index). */
  store: DocStore;
  /** Sharing (W10): null while it loads, or in a build without it. */
  sharing: LibrarySharing | null;
  /** Its chunk settled (loaded or failed), or the build has no sharing. */
  sharingReady: boolean;
};

type ImagesModule =
  typeof import("@/lib/platform/web/library/web-library-images");
let imagesHost: Promise<ImagesModule> | null = null;

/** The images host's lazy chunk, loaded once; `retry` starts over. */
function loadImagesHost(retry = false): Promise<ImagesModule> {
  if (!imagesHost || retry)
    imagesHost = import("@/lib/platform/web/library/web-library-images");
  return imagesHost;
}

/** Image GC waits this long for an idle moment in browsers without `requestIdleCallback`. */
const GC_IDLE_FALLBACK_MS = 10_000;

/**
 * Runs the image store's daily GC once the tab is idle, as this browser's
 * maintenance tab only (§4.1): never beside another tab's run, and never
 * without Web Locks (§4.3). Returns the cancel.
 */
function scheduleImageGc(store: IdbBlobStore): () => void {
  const run = () =>
    void withMaintenance(browserLocks(), () => store.gcIfDue()).catch(() => {});
  if (typeof requestIdleCallback === "function") {
    const handle = requestIdleCallback(run, { timeout: 60_000 });
    return () => cancelIdleCallback(handle);
  }
  const timer = setTimeout(run, GC_IDLE_FALLBACK_MS);
  return () => clearTimeout(timer);
}

/** The pill after a received copy could not be added. */
function copyFailureMessage(failure: string): string {
  switch (failure) {
    case "too_large":
      return "This document is too large for My documents.";
    case "too_new":
      return "This document was made with a newer TinyDocy. Reload, then copy it again.";
    default:
      return "This copy couldn’t be added. Download the document in the sandbox and import it here instead.";
  }
}

/** Whether `index` has the document, listed or in the Trash. */
function isListed(index: IdbDocumentIndex, id: string): boolean {
  const snapshot = index.snapshot();
  return (
    snapshot.items.some((item) => item.id === id) ||
    (snapshot.trashed?.some((item) => item.id === id) ?? false)
  );
}

/** (W10) A join link when this page couldn't load sharing. */
const JOIN_UNAVAILABLE =
  "Couldn’t add this live document: sharing didn’t load. Reload the page, then open the link again.";

/**
 * (W10) The share a join address (`/library/join#id=…&e=…`) carried: read
 * once, then the fragment leaves the address bar and history at once,
 * before anything else can read it. Nothing is stored until Add. A build
 * without sharing still strips it, and reads nothing.
 */
function useJoinLink(): [JoinTarget | null, () => void] {
  const [link, setLink] = useState<JoinTarget | null>(null);
  const captured = useRef(false);
  useEffect(() => {
    if (captured.current) return;
    // The flag is checked inline at each use, so a build without sharing
    // keeps none of the link grammar or its copy.
    const taken = takeJoinFragment(
      window,
      process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1" ? readJoinFragment : null,
    );
    if (!taken) return;
    captured.current = true;
    const timer = setTimeout(taken.clear, 0);
    if (process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1") {
      const { fragment } = taken;
      if (fragment?.kind === "join") setLink(fragment.link);
      else if (fragment) announce(LINK_PROBLEM_COPY[fragment.kind]);
    }
    return () => clearTimeout(timer);
  }, []);
  return [link, useCallback(() => setLink(null), [])];
}

/** Opens storage, the index and the session; closes all on unmount. */
function useLibraryConnection() {
  const [library, setLibrary] = useState<Library | null>(null);
  const [problem, setProblem] = useState<ProblemKind | null>(null);
  const [blocked, setBlocked] = useState(false);
  const storage = useStorageHealth();
  const { onHealth, noteGrowth, checkMarker } = storage;
  const [closeLibrary, setCloseLibrary] = useState<() => Promise<void>>(
    () => async () => {},
  );

  useEffect(() => {
    let cancelled = false;
    let close = () => {};
    // Another tab deleted the library: drop the queued edits (they'd only
    // fail against the deleted database) and disarm `beforeunload` (W6).
    let drop = () => {};
    const onEvent = (event: LibraryEvent) => {
      if (cancelled) return;
      if (event === "library_upgrade_blocked") setBlocked(true);
      else if (event === "library_upgrade_unblocked") setBlocked(false);
      else if (event === "library_reload") setProblem("library_reload");
      else if (event === "library_too_new") setProblem("library_too_new");
      else if (event === "library_deleted") {
        drop();
        setProblem("library_deleted");
      }
    };
    openLibraryDb({ onEvent })
      .then(async (db) => {
        const idb = new IdbDocStore({ library: db });
        let index: IdbDocumentIndex | null = null;
        const store: DocStore = {
          load: (id) => idb.load(id),
          // The index patches the entry from the append and tells the other
          // tabs only when a title or snippet moved (§2.2): typing never
          // re-reads the library.
          append: (id, record) =>
            idb.append(id, record).then((seq) => {
              noteGrowth(record.update.byteLength);
              index?.noteContentChange({
                id,
                title: record.title,
                snippet: record.snippet,
                modifiedAt: Date.now(),
              });
              return seq;
            }),
          compact: (id, state, upTo) => idb.compact(id, state, upTo),
          close: (id) => idb.close(id),
          flush: () => idb.flush(),
        };
        // Images (W11): every hash this tab stores is a pending reference
        // until a stored state names it; references follow each stored
        // state, at open and compaction (image store spec §3.4).
        const rawBlobs = new IdbBlobStore({ library: db });
        const blobs = withPendingRefs(rawBlobs);
        // An append the unload cuts off is kept and stored next time (#479).
        const journal = createUnloadJournal(
          browserJournalStorage(),
          db.evictionSentinel ?? "",
        );
        // Sharing (W10) loads with the index; a joined document's writer
        // waits for it before deciding whether the document may be seeded.
        let sharingKit: Promise<LibrarySharing | null> | null = null;
        const session = createWebDocSession({
          store,
          describe: describeDoc,
          setTitle: setTitleText,
          onStoredState: recountStoredStates(blobs),
          onHealth,
          journal,
          ...(process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1"
            ? {
                awaitsFirstSync: (docId: string) =>
                  (sharingKit ?? Promise.resolve(null)).then(
                    (kit) => kit?.host.awaitsFirstSync(docId) ?? false,
                    () => false,
                  ),
              }
            : {}),
        });
        checkMarker(db.evictionSentinel);
        index = await IdbDocumentIndex.open({
          library: db,
          // Writes the unload cuts off are replayed here next time (#484).
          journal: createIndexJournal(
            browserJournalStorage(),
            db.evictionSentinel ?? "",
          ),
          renameTitle: (id, title) => {
            session.rename(id, title).catch(() => {
              announce("Couldn’t rename this document. Try again.");
              opened.reload();
            });
          },
          onPurged: forgetPurged({ blobs, journal }),
        });
        const cancelGc = scheduleImageGc(rawBlobs);
        const opened: IdbDocumentIndex = index;
        // What the last page couldn't save: stored now, whether or not the
        // document is opened again.
        void session
          .recoverJournaled((id) => isListed(opened, id))
          .catch(() => {});
        if (process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1")
          sharingKit = import("@/lib/platform/web/library/library-sharing")
            .then((module) =>
              module.createLibrarySharing({
                db,
                index: opened,
                session,
                store,
                blobs,
                locks: browserLocks(),
              }),
            )
            // Without its chunk the library still works, unshared.
            .catch(() => null);
        // Batches still queued are written before another tab's upgrade
        // closes this connection (§2.2 As built).
        const unhook = db.addCloseHook(async () => {
          await session.flush();
          await opened.settled();
        });
        // Index writes (a move, a trash) count as unsaved too.
        const shell = new BrowserShell({
          flush: async () => {
            await session.flush();
            await opened.settled();
          },
          hasUnsaved: () => session.hasUnsaved() || opened.hasPendingWrites,
        });
        const onShow = (event: PageTransitionEvent) => {
          if (event.persisted) opened.reload();
        };
        const onVisible = () => {
          if (document.visibilityState === "visible") opened.reload();
        };
        window.addEventListener("pageshow", onShow);
        document.addEventListener("visibilitychange", onVisible);
        const shutdown = async () => {
          cancelGc();
          if (process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1")
            void sharingKit?.then((kit) => kit?.dispose());
          window.removeEventListener("pageshow", onShow);
          document.removeEventListener("visibilitychange", onVisible);
          shell.dispose();
          unhook();
          opened.destroy();
          await session.dispose().catch(() => {});
          await idb.dispose();
          db.close();
        };
        close = () => void shutdown();
        drop = () => {
          shell.dispose();
          void session.dispose().catch(() => {});
        };
        if (cancelled) close();
        else {
          setLibrary({
            db,
            session,
            index: opened,
            images: null,
            store,
            sharing: null,
            sharingReady: sharingKit === null,
          });
          void sharingKit?.then((sharing) => {
            if (cancelled) return;
            setLibrary(
              (current) =>
                current && { ...current, sharing, sharingReady: true },
            );
            if (!sharing) return;
            // A share a closed tab left half made is stopped (§8.1).
            void sharing.host.recoverPending().catch(() => 0);
          });
          // With the editor's chunk, which needs the same media kit; a
          // failed load is retried once, then asks for a reload. A live
          // document's images come from its share (W10).
          Promise.all([
            loadImagesHost().catch(() => loadImagesHost(true)),
            sharingKit,
          ]).then(
            ([{ createWebLibraryImages }, sharing]) => {
              if (cancelled) return;
              const images = createWebLibraryImages(sharing?.images ?? blobs);
              setLibrary((current) => current && { ...current, images });
            },
            () => {
              if (cancelled) return;
              setLibrary(
                (current) => current && { ...current, images: "failed" },
              );
            },
          );
          // Delete my library (§6.5) closes everything first.
          setCloseLibrary(() => shutdown);
        }
      })
      .catch(() => {
        if (!cancelled) setProblem("library_unavailable");
      });
    return () => {
      cancelled = true;
      close();
    };
  }, [onHealth, noteGrowth, checkMarker]);

  return { library, problem, setProblem, blocked, storage, closeLibrary };
}

export function LibraryRoot() {
  const { library, problem, setProblem, blocked, storage, closeLibrary } =
    useLibraryConnection();
  const [joinLink, clearJoin] = useJoinLink();
  // (W10) Sharing couldn't load (its chunk failed, or no sync server): the
  // link is already out of the address bar, so say why nothing happened.
  const sharingMissing =
    process.env.NEXT_PUBLIC_LIBRARY_SHARING === "1" &&
    library?.sharingReady === true &&
    !library.sharing;
  useEffect(() => {
    if (!joinLink || !sharingMissing) return;
    announce(JOIN_UNAVAILABLE);
    clearJoin();
  }, [joinLink, sharingMissing, clearJoin]);
  const [view, setView] = useState<View>({ kind: "home" });
  const [localeReady, setLocaleReady] = useState(pseudoLocale === null);
  useEffect(() => {
    let live = true;
    void pseudoLocale?.then(() => {
      if (live) setLocaleReady(true);
    });
    return () => {
      live = false;
    };
  }, []);
  const { phone, docked } = useLibraryLayout();
  const narrow = !docked;
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // The editor chunk starts loading at once, as the sandbox does.
  useEffect(() => {
    void import("@/components/document-editor/document-editor");
    void loadImagesHost().catch(() => {});
  }, []);

  useEffect(() => {
    takeOpenedDoc();
    setView(viewFromHistory());
    const onPop = () => setView(viewFromHistory());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const show = useCallback(
    (next: View) => {
      pushView(next);
      setView(next);
      if (narrow) setSidebarOpen(false);
    },
    [narrow],
  );

  // ‹ Back (phones): the system Back when the entry below is ours, else
  // home in place (a reload or a new tab opened on a document).
  const onBack = useCallback(() => {
    if (historyDepth() > 0) {
      history.back();
      return;
    }
    replaceView({ kind: "home" });
    setView({ kind: "home" });
  }, []);

  const onOpenDocument = useCallback(
    (id: string, target: OpenTarget) => {
      if (target === "current") {
        show({ kind: "doc", id });
        return;
      }
      // The document goes in the new tab's name, never in its URL.
      window.open(
        LIBRARY_PATH,
        `${OPEN_NAME}${id}`,
        target === "window" ? "popup" : undefined,
      );
    },
    [show],
  );

  const onOpenPlace = useCallback(
    (place: LibraryPlace, target: OpenTarget) => {
      // A list has no tab of its own (its place never reaches a URL):
      // ⌘-click opens it here.
      void target;
      show({ kind: "place", place });
    },
    [show],
  );

  // A window the sandbox opened to receive a copy (§5.2): read once, so a
  // second effect run (React's strict mode) still receives.
  const [receiving] = useState(() => window.name === RECEIVE_WINDOW_NAME);
  const [copy, setCopy] = useState<ReceivedCopy | null>(null);
  const [adding, setAdding] = useState(false);
  // Open or not, never the `library` object: it changes when the images
  // host arrives, and a rerun's cleanup would cut `window.opener` before
  // the copy came, leaving nothing listening.
  const libraryOpen = library !== null;
  useEffect(() => {
    if (!libraryOpen || !receiving) return;
    window.name = "";
    return receiveCopy(
      (message) => {
        // Converted at once, in the import worker; nothing is stored
        // until Add, and the dialog names what Add would store.
        void (async () => {
          const { createImportConverter } = await import(
            "@/lib/import/convert-client"
          );
          const converter = createImportConverter();
          try {
            const result = await convertCopy(message, (name, bytes) =>
              converter.convert(name, bytes),
            );
            if (result.ok) setCopy(result.received);
            else announce(copyFailureMessage(result.failure));
          } finally {
            converter.dispose();
          }
        })().catch(() => announce(copyFailureMessage("unavailable")));
      },
      {
        here: window,
        opener: window.opener as Window | null,
        sandboxOrigin: sandboxOrigin(),
      },
    );
  }, [libraryOpen, receiving]);

  const addCopy = useCallback(async () => {
    if (!library || !copy) return;
    setAdding(true);
    try {
      const result = await storeCopy({
        received: copy,
        index: library.index,
        store: library.store,
      });
      if (result.ok) {
        announce("Copied to My documents.", {
          action: {
            label: "Open",
            run: () => onOpenDocument(result.id, "current"),
          },
        });
      } else announce(copyFailureMessage(result.failure));
    } catch {
      announce(copyFailureMessage("unavailable"));
    } finally {
      setAdding(false);
      setCopy(null);
    }
  }, [library, copy, onOpenDocument]);

  if (problem === "library_unavailable") {
    return <LibraryProblem kind="library_unavailable" />;
  }
  if (!library || !localeReady) return null;

  return (
    <LibraryProvider
      index={library.index}
      onOpenDocument={onOpenDocument}
      onOpenPlace={onOpenPlace}
      activeDocumentId={view.kind === "doc" ? view.id : null}
      phone={phone}
    >
      <CopyDialog
        title={copy ? copy.title : null}
        busy={adding}
        onAdd={() => void addCopy()}
        onCancel={() => setCopy(null)}
      />
      {joinLink && library?.sharing && problem === null ? (
        <LibraryJoin
          sharing={library.sharing}
          link={joinLink}
          onJoined={(id) => show({ kind: "doc", id })}
          onClose={clearJoin}
        />
      ) : null}
      <Shell
        library={library}
        view={view}
        narrow={narrow}
        phone={phone}
        onBack={onBack}
        sidebarOpen={sidebarOpen}
        setSidebarOpen={setSidebarOpen}
        onHome={() => show({ kind: "home" })}
        notices={
          <>
            {blocked ? <LibraryProblem kind="library_upgrade_blocked" /> : null}
            {problem === "library_reload" ||
            problem === "library_too_new" ||
            problem === "library_deleted" ||
            problem === "delete_failed" ? (
              <LibraryProblem kind={problem} />
            ) : null}
          </>
        }
        onOpenTrash={() => show({ kind: "place", place: { kind: "trash" } })}
        libraryClosed={
          problem === "library_deleted" || problem === "delete_failed"
        }
        storage={storage}
        onDeleteLibrary={async (onBlocked) => {
          const result = await deleteThisLibrary(closeLibrary, onBlocked);
          // The library is closed by now: nothing may look editable.
          if (result === "failed") setProblem("delete_failed");
          return result;
        }}
        readOnly={problem !== null}
      />
    </LibraryProvider>
  );
}

function SidebarHead() {
  return (
    <div className="lw-sidebar-head">
      <p className="lw-heading">My documents</p>
      <p className="lw-muted">Stored in this browser</p>
    </div>
  );
}

function SandboxLink() {
  return (
    <a
      className="lw-sandbox"
      href={SANDBOX_HREF}
      aria-label="Public sandbox, opens the public site. Everyone can see and edit these."
    >
      <span className="lw-heading">
        Public sandbox
        <ExternalLinkIcon aria-hidden="true" />
      </span>
      <span className="lw-muted">Everyone can see and edit these</span>
    </a>
  );
}

/**
 * An open flag scoped to one view: closed as soon as the view changes (a
 * Back gesture), and never reopened by coming back to it.
 */
function useViewSheet(viewKey: string): [boolean, (open: boolean) => void] {
  const [openFor, setOpenFor] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new view is the trigger
  useEffect(() => setOpenFor(null), [viewKey]);
  const setOpen = useCallback(
    (open: boolean) => setOpenFor(open ? viewKey : null),
    [viewKey],
  );
  return [openFor === viewKey, setOpen];
}

function Shell({
  library,
  view,
  narrow,
  phone,
  onBack,
  sidebarOpen,
  setSidebarOpen,
  onHome,
  notices,
  readOnly,
  storage,
  onDeleteLibrary,
  onOpenTrash,
  libraryClosed,
}: {
  library: Library;
  view: View;
  narrow: boolean;
  /** Below 768 px: the phone shell (M21). */
  phone: boolean;
  onBack: () => void;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  onHome: () => void;
  notices: ReactNode;
  readOnly: boolean;
  storage: StorageHealth;
  onDeleteLibrary: (onBlocked: () => void) => Promise<DeleteLibraryResult>;
  onOpenTrash: () => void;
  /** Deleted (here or in another tab) or closed by a failed delete. */
  libraryClosed: boolean;
}) {
  const { actions, snapshot } = useLibrary();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  // Import (§6.4): open with the picker, or with dropped files.
  const [importing, setImporting] = useState<{
    files: { path: string; blob: Blob }[] | null;
    entries?: FileSystemEntry[] | null;
  } | null>(null);
  // Nothing comes in while the library is read-only, deleted or closed.
  const canImport = !readOnly && !libraryClosed;
  const importable = useRef(canImport);
  importable.current = canImport;
  // Files and folders dropped on My documents are imported (§6.4); a
  // drop the editor took (an image into a document), or a link or text
  // dropped, is left alone.
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const onDragOver = (event: DragEvent) => {
      if (importable.current && event.dataTransfer?.types.includes("Files"))
        event.preventDefault();
    };
    const onDrop = (event: DragEvent) => {
      const transfer = event.dataTransfer;
      if (event.defaultPrevented || !transfer || !importable.current) return;
      const items = [...transfer.items].filter((item) => item.kind === "file");
      if (items.length === 0) return;
      event.preventDefault();
      // Entries can be read only during the drop: folders are walked
      // later, in the import dialog's chunk.
      const entries = items.map((item) => item.webkitGetAsEntry?.() ?? null);
      if (entries.every((entry) => entry !== null)) {
        setImporting({ files: null, entries: entries as FileSystemEntry[] });
        return;
      }
      setImporting({
        files: [...transfer.files].map((file) => ({
          path: file.name,
          blob: file,
        })),
      });
    };
    shell.addEventListener("dragover", onDragOver);
    shell.addEventListener("drop", onDrop);
    return () => {
      shell.removeEventListener("dragover", onDragOver);
      shell.removeEventListener("drop", onDrop);
    };
  }, []);
  const openCard = useCallback(() => setCardOpen(true), []);
  // Backups (W7): the reminder pill and card, Export all and its pill.
  const reminder = useBackupReminder(library.db);
  const exporter = useExportAll(library.db, library.session, reminder.refresh);
  // The backup folder (W8, Chromium only): mirrors on its own schedule.
  const folder = useBackupFolder(library.db, reminder.refresh);
  useFirstRunNudge(
    library.db,
    snapshot.items.length,
    openCard,
    // Never over a document being written or a dialog that's open.
    view.kind !== "doc" && !deleteOpen,
  );
  // The export loads before its click (§6.1, the save picker's gesture).
  useEffect(() => {
    if (cardOpen || deleteOpen) prefetchExport();
  }, [cardOpen, deleteOpen]);
  // From the first document on, the eviction marker names this library.
  const held = snapshot.items.length + snapshot.trashCount;
  const { noteDocuments } = storage;
  useEffect(() => noteDocuments(held), [noteDocuments, held]);

  useEffect(() => {
    const stop = trackRegionFocus(document.body);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "F6") {
        event.preventDefault();
        const label = cycleRegion(document.body, event.shiftKey);
        if (label) announce(label);
      } else if (isQuickOpenKey(event, isMac())) {
        event.preventDefault();
        actions.openQuickOpen();
      } else if (event.key === "Escape" && narrow && sidebarOpen) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      stop();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [actions, narrow, sidebarOpen, setSidebarOpen]);

  // Recent stamps what this tab opens.
  const openedId = view.kind === "doc" ? view.id : null;
  useEffect(() => {
    if (openedId) library.index.markOpened(openedId);
  }, [library.index, openedId]);

  const showSidebar = !narrow || sidebarOpen;
  const overlay = narrow && sidebarOpen;
  const sideRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // The overlay takes focus when it opens and gives it back to its toggle
  // when it closes (UX §4.5); the page behind it is inert meanwhile.
  useEffect(() => {
    if (!overlay) return;
    sideRef.current
      ?.querySelector<HTMLElement>("input, button, [tabindex='0']")
      ?.focus();
    const toggle = toggleRef.current;
    return () => toggle?.focus();
  }, [overlay]);
  const place: LibraryPlace | null =
    view.kind === "place"
      ? view.place
      : view.kind === "home"
        ? { kind: "recent" }
        : null;
  const open =
    view.kind === "doc"
      ? (snapshot.items.find((doc) => doc.id === view.id) ??
        snapshot.trashed?.find((doc) => doc.id === view.id))
      : undefined;
  const openLive =
    view.kind === "doc" && snapshot.items.some((doc) => doc.id === view.id);
  const title = open
    ? entryTitle(open)
    : view.kind === "home" && phone
      ? "My documents"
      : place
        ? placeTitle(place, snapshot)
        : "";
  // Sheets that belong to one view: a Back gesture (popstate) changes the
  // view under them, and they must not reappear on the next one.
  const viewKey =
    view.kind === "doc"
      ? `doc:${view.id}`
      : view.kind === "place"
        ? listPlaceKey(view.place)
        : view.kind;
  const [renaming, setRenaming] = useViewSheet(viewKey);
  // Storage and install on phones (M23): the platform gates OS
  // capabilities and copy only, never layout (PT-D2).
  const [platform] = useState(currentPhonePlatform);
  const [engine] = useState(() => detectEngine(navigator.userAgent));
  const [installOpen, setInstallOpen] = useViewSheet(viewKey);
  // Send a copy belongs to its document (M24 review): a Back gesture
  // closes it for good, as Rename.
  const [sendOpen, setSendOpen] = useViewSheet(viewKey);
  // Stop a link with a key… (W10, Q2 = a), from the This browser card.
  const [stopKeyOpen, setStopKeyOpen] = useState(false);
  const promptAvailable = useInstallPrompt();
  const persistedAfterInstall = useAppInstalledPersist(engine);
  const canInstall = showAndroidInstall({
    platform,
    promptAvailable,
    documentCount: snapshot.items.length,
  });
  const [iosDismissed, setIosDismissed] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    readIosCardDismissed(library.db).then(
      (value) => live && setIosDismissed(value),
      () => live && setIosDismissed(false),
    );
    return () => {
      live = false;
    };
  }, [library.db]);
  const showIosCard =
    iosDismissed === false &&
    showIosFirstRunCard({
      platform,
      standalone: isStandalone(),
      empty: snapshot.items.length + snapshot.trashCount === 0,
      removed: storage.removed,
      dismissed: false,
    });
  const inAppCopy = inAppBrowserCopy({
    userAgent: navigator.userAgent,
    platform,
  });
  // The chip's (or the phone header's) warning: saving, then backups (W8).
  const storageWarning = storage.failing
    ? "Can’t save"
    : folder.status.kind === "needs_permission"
      ? "Reconnect backups"
      : undefined;
  const storageCard = (
    <StorageCard
      onExportAll={() => {
        setCardOpen(false);
        void exporter.start();
      }}
      onDeleteLibrary={() => {
        setCardOpen(false);
        setDeleteOpen(true);
      }}
      onImport={
        canImport
          ? () => {
              setCardOpen(false);
              setImporting({ files: null });
            }
          : undefined
      }
      onStopWithKey={
        library.sharing
          ? () => {
              setCardOpen(false);
              setStopKeyOpen(true);
            }
          : undefined
      }
      folder={folder}
      reminder={
        reminder.card
          ? {
              copy: reminder.card,
              onSnooze: reminder.snooze,
              onDontRemind: reminder.dontRemind,
            }
          : null
      }
      phone={
        platform
          ? {
              platform,
              onHowToInstall: () => {
                setCardOpen(false);
                setInstallOpen(true);
              },
              install: canInstall,
              persistedAfterInstall,
            }
          : null
      }
    />
  );
  // A document's ⋯ on a phone: its row menu, plus the storage card (the
  // chip moves into ⋯ there, §4.2).
  const onDocMore = (anchor: HTMLElement) => {
    if (view.kind !== "doc") return;
    actions.openMenu({ kind: "doc", id: view.id }, anchor, false, [
      {
        id: "send-copy",
        label: "Send a copy…",
        run: () => setSendOpen(true),
      },
      {
        id: "storage",
        label: "Stored in this browser…",
        run: () => setCardOpen(true),
      },
      // ⋯ › Install app, only while Android's prompt is captured (§3.2).
      ...(canInstall
        ? [{ id: "install", label: "Install app", run: installApp }]
        : []),
    ]);
  };
  // Sharing (W10): the open document's chip, in the tab that writes it.
  const shareControl =
    view.kind === "doc" &&
    open &&
    openLive &&
    library.sharing &&
    !readOnly &&
    !libraryClosed ? (
      <LibraryShare
        sharing={library.sharing}
        session={library.session}
        docId={view.id}
        title={entryTitle(open)}
        phone={phone}
        onOpen={(id) => actions.open(id)}
        onJoinCancelled={(id) => {
          // Nothing arrived: the empty copy goes to Trash.
          void library.index.trash([id]);
          onHome();
        }}
      />
    ) : null;
  const showFab =
    phone &&
    view.kind === "home" &&
    !readOnly &&
    !libraryClosed &&
    snapshot.items.length + snapshot.trashCount > 0;
  return (
    <div
      ref={shellRef}
      className="lw-shell"
      data-narrow={narrow ? "" : undefined}
      data-phone={phone ? "" : undefined}
    >
      {showSidebar ? (
        <div
          ref={sideRef}
          className="lw-side"
          data-overlay={narrow ? "" : undefined}
        >
          <LibrarySidebar
            label="My documents"
            currentPlace={place}
            header={
              phone ? (
                <DrawerHead onClose={() => setSidebarOpen(false)}>
                  <SidebarHead />
                </DrawerHead>
              ) : (
                <SidebarHead />
              )
            }
            footer={
              phone ? (
                <>
                  <DrawerStorageRow
                    onOpen={() => {
                      setSidebarOpen(false);
                      setCardOpen(true);
                    }}
                  />
                  <SandboxLink />
                </>
              ) : (
                <>
                  <ReminderPill reminder={reminder} onOpen={openCard} />
                  <SandboxLink />
                </>
              )
            }
          />
        </div>
      ) : null}
      {overlay ? (
        // Outside the overlay: a click closes it.
        <div
          className="lw-scrim"
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}
      <div className="lw-main" inert={overlay}>
        {phone ? (
          <PhoneHeader
            title={title}
            home={view.kind === "home"}
            menuOpen={sidebarOpen}
            menuRef={toggleRef}
            onMenu={() => setSidebarOpen(!sidebarOpen)}
            onBack={onBack}
            onSearch={view.kind === "doc" ? undefined : actions.openQuickOpen}
            onStorage={view.kind === "doc" ? undefined : openCard}
            storageWarning={storageWarning}
            onRename={
              view.kind === "doc" && openLive && !readOnly
                ? () => setRenaming(true)
                : undefined
            }
            onMore={view.kind === "doc" ? onDocMore : undefined}
            actions={
              view.kind === "doc" && open ? (
                <>
                  {shareControl}
                  <button
                    type="button"
                    className="lwp-icon"
                    aria-label="Share"
                    onClick={() => setSendOpen(true)}
                  >
                    <ShareIcon aria-hidden="true" />
                  </button>
                </>
              ) : null
            }
          />
        ) : (
          <header className="lw-bar">
            {narrow ? (
              <button
                type="button"
                ref={toggleRef}
                className="lw-toggle"
                aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
                aria-expanded={sidebarOpen}
                onClick={() => setSidebarOpen(!sidebarOpen)}
              >
                <PanelLeftIcon aria-hidden="true" />
              </button>
            ) : null}
            <span className="lw-bar-title" dir="auto">
              {open
                ? entryTitle(open)
                : place
                  ? placeTitle(place, snapshot)
                  : ""}
            </span>
            {shareControl}
            <BrowserChip
              warning={storageWarning}
              open={cardOpen}
              onOpenChange={setCardOpen}
              card={storageCard}
            />
          </header>
        )}
        {inAppCopy ? <InAppBanner copy={inAppCopy} /> : null}
        {notices}
        {/* Nothing to save into once the library is gone or closed. */}
        {libraryClosed ? null : (
          <StorageNotices
            storage={storage}
            session={library.session}
            index={library.index}
            onOpenTrash={onOpenTrash}
            onExportAll={() => void exporter.start()}
          />
        )}
        <section
          className="lw-content"
          data-region=""
          aria-label="Document"
          data-view={view.kind}
        >
          <MainArea
            library={library}
            view={view}
            phone={phone}
            reminderPill={
              <ReminderPill reminder={reminder} onOpen={openCard} />
            }
            firstRunCard={
              showIosCard ? (
                <IosFirstRunCard
                  platform={platform}
                  onHowTo={() => setInstallOpen(true)}
                  onDismiss={() => {
                    setIosDismissed(true);
                    void dismissIosCard(library.db, Date.now()).catch(() => {});
                  }}
                />
              ) : null
            }
            place={place}
            readOnly={readOnly}
            onHome={onHome}
            storage={storage}
            onImport={
              canImport ? () => setImporting({ files: null }) : undefined
            }
          />
        </section>
      </div>
      {view.kind === "doc" ? null : <StatusPill placement="shell" />}
      {showFab ? (
        <NewFab onCreate={() => actions.createDocumentHere()} />
      ) : null}
      {phone && cardOpen ? (
        <StorageSheet card={storageCard} onClose={() => setCardOpen(false)} />
      ) : null}
      {sendOpen && open && view.kind === "doc" ? (
        <SendCopySheet
          phone={phone}
          docId={view.id}
          title={entryTitle(open)}
          onClose={() => setSendOpen(false)}
        />
      ) : null}
      {stopKeyOpen && library.sharing ? (
        <LibraryStopWithKey
          sharing={library.sharing}
          open={stopKeyOpen}
          onClose={() => setStopKeyOpen(false)}
        />
      ) : null}
      {installOpen ? (
        <InstallStepsSheet
          phone={phone}
          hasDocuments={snapshot.items.length > 0}
          onExportAll={() => {
            setInstallOpen(false);
            void exporter.start();
          }}
          onClose={() => setInstallOpen(false)}
        />
      ) : null}
      {renaming && open && view.kind === "doc" ? (
        <RenameSheet
          title={entryTitle(open)}
          onRename={(next) =>
            actions.rename({ kind: "doc", id: view.id }, next)
          }
          onClose={() => setRenaming(false)}
        />
      ) : null}
      {importing ? (
        <ImportDialog
          db={library.db}
          session={library.session}
          initialFiles={importing.files}
          initialEntries={importing.entries ?? null}
          onOpenDocument={(id) => actions.open(id)}
          onClose={() => {
            setImporting(null);
            // Imported rows were written straight to storage.
            library.index.reload();
          }}
        />
      ) : null}
      <ExportPill
        status={exporter.status}
        onCancel={exporter.cancel}
        onDismiss={exporter.dismiss}
      />
      {deleteOpen ? (
        <DeleteLibraryDialog
          open={deleteOpen}
          onOpenChange={(open) => {
            setDeleteOpen(open);
            // Back where the dialog came from (the card has closed).
            if (!open)
              requestAnimationFrame(() =>
                document
                  .querySelector<HTMLElement>('[data-testid="browser-chip"]')
                  ?.focus(),
              );
          }}
          documentCount={snapshot.items.length + snapshot.trashCount}
          onDelete={onDeleteLibrary}
          // Export first, then decide: the dialog makes way for the pill,
          // and Delete waits while an export runs.
          onExportAll={() => {
            setDeleteOpen(false);
            void exporter.start();
          }}
          exporting={exporter.status.kind === "running"}
        />
      ) : null}
    </div>
  );
}

function MainArea({
  library,
  view,
  phone,
  reminderPill,
  firstRunCard,
  place,
  readOnly,
  onHome,
  storage,
  onImport,
}: {
  library: Library;
  view: View;
  phone: boolean;
  /** "Back up your documents ›": on a phone it heads the home list. */
  reminderPill: ReactNode;
  /** The iOS first-run choice card (M23), above [New document]. */
  firstRunCard: ReactNode;
  place: LibraryPlace | null;
  readOnly: boolean;
  onHome: () => void;
  storage: StorageHealth;
  /** Absent while the library is read-only, deleted or closed. */
  onImport?: () => void;
}): ReactNode {
  const { snapshot, actions } = useLibrary();
  if (!snapshot.ready) return null;
  if (view.kind === "invalid") {
    return <LibraryProblem kind="not_in_browser" onAction={onHome} />;
  }
  if (view.kind === "doc") {
    const live = snapshot.items.find((doc) => doc.id === view.id);
    const trashed = snapshot.trashed?.find((doc) => doc.id === view.id);
    if (!live && !trashed) {
      return <LibraryProblem kind="not_in_browser" onAction={onHome} />;
    }
    return (
      <OpenDocument
        key={view.id}
        session={library.session}
        lineage={library.index.lineageOf(view.id)}
        images={library.images}
        docId={view.id}
        readOnly={readOnly || !live}
        trashedTitle={live ? null : entryTitle(trashed ?? { title: "" })}
      />
    );
  }
  if (
    view.kind === "home" &&
    snapshot.items.length === 0 &&
    snapshot.trashCount === 0
  ) {
    // The browser cleared a library this one held (W6, §3.4).
    if (storage.removed) {
      return (
        <LibraryRemoved
          handlers={{
            start_empty: storage.startEmpty,
            import_backup: onImport,
          }}
        />
      );
    }
    // The installed Safari app has its own library (§9).
    if (detectEngine(navigator.userAgent) === "webkit" && isStandalone()) {
      return <InstalledSafariEmpty handlers={{ import: onImport }} />;
    }
    return (
      <FirstRun
        onCreate={() => actions.createDocumentHere()}
        onImport={onImport}
        card={firstRunCard}
      />
    );
  }
  if (!place) return null;
  if (phone) {
    if (view.kind === "home") return <PhoneHome top={reminderPill} />;
    return place.kind === "trash" ? (
      <PhoneTrash />
    ) : (
      <PhonePlace key={listPlaceKey(place)} place={place} />
    );
  }
  return (
    <div className="lw-list" data-title={placeTitle(place, snapshot)}>
      <LibraryList key={listPlaceKey(place)} place={place} />
    </div>
  );
}

function FirstRun({
  onCreate,
  onImport,
  card,
}: {
  onCreate: () => void;
  onImport?: () => void;
  /** iOS in a Safari tab: install first (phones and tablets §3.2). */
  card?: ReactNode;
}) {
  return (
    <section className="lw-first-run" aria-labelledby="lw-first-run-title">
      <h1 id="lw-first-run-title">My documents</h1>
      <p>
        <bdi>
          Documents you create here are saved in this browser on this device.
          They aren’t shared and aren’t sent to our server.
        </bdi>
      </p>
      <p className="lw-muted">
        <bdi>
          Had documents here before? Your browser may have removed them.
        </bdi>
      </p>
      {card}
      <div className="lw-actions">
        <Button onClick={onCreate}>New document</Button>
        {onImport ? (
          <Button variant="outline" onClick={onImport}>
            Import…
          </Button>
        ) : null}
      </div>
      <p>
        {/* A full page load: the sandbox is another place (§5.1). */}
        <a href={SANDBOX_HREF}>Try the public Playground</a>
      </p>
    </section>
  );
}

const noop = () => () => {};

/**
 * Why an open library document is read-only, for comments (§6.2): reading
 * mode still takes them; Trash and a library this tab may not write don't.
 */
function readOnlyReasonOf(state: {
  trashed: boolean;
  readOnly: boolean;
  reading: boolean;
}): string | null {
  if (state.trashed) return "trashed";
  if (state.readOnly) return "library_read_only";
  return state.reading ? "reading" : null;
}

/**
 * One open document: the lease banner above the editor. Holds its own
 * handle, so the lease is known before the editor chunk arrives.
 */
const OpenDocument = memo(function OpenDocument({
  session,
  lineage,
  images,
  docId,
  readOnly,
  trashedTitle,
}: {
  session: WebDocSession;
  /** The document's frozen lineage: comments mount with it. */
  lineage: string | null;
  images: ImageStoreHost | null | "failed";
  docId: string;
  readOnly: boolean;
  /** Set while the document is in Trash: readable, not editable (UX §5.3). */
  trashedTitle: string | null;
}) {
  const [handle, setHandle] = useState<DocHandle | null>(null);
  useEffect(() => {
    const opened = session.open(docId);
    setHandle(opened);
    return opened.release;
  }, [session, docId]);
  // One control per handle: a new object each render would re-subscribe.
  const lease = useMemo(
    () => (handle ? session.lease(docId) : null),
    [handle, session, docId],
  );
  const state = useSyncExternalStore(
    handle?.subscribe ?? noop,
    () => handle?.getState() ?? null,
    () => null,
  );
  const focusEditor = useCallback(() => {
    document.querySelector<HTMLElement>(".lw-doc .ProseMirror")?.focus();
  }, []);
  // A library document takes comments as a Local desktop one does, its
  // owner managing every thread (comments design §6.3, D39). The editor
  // drops them in a build without `NEXT_PUBLIC_COMMENTS=on`.
  const comments = useMemo<DocumentComments | undefined>(
    () => (lineage ? { lineage, kind: "library", role: "owner" } : undefined),
    [lineage],
  );

  if (images === "failed") return <LibraryProblem kind="editor_unavailable" />;
  if (state?.error) {
    return (
      <LibraryProblem
        kind={
          state.error.code === "not_found" ? "not_in_browser" : "doc_unreadable"
        }
      />
    );
  }
  return (
    <DocSessionProvider value={session}>
      <div className="lw-banner-slot">
        {trashedTitle !== null ? (
          <p className="lw-problem lw-problem-banner" role="status" dir="auto">
            {`“${trashedTitle}” is in Trash. Restore it to keep editing.`}
          </p>
        ) : null}
        <LeaseBanner lease={lease} onEditingHere={focusEditor} />
      </div>
      <div className="lw-doc" data-document-id={docId}>
        <PageFrame>
          {({ readOnly: reading, outlineOverlay }) =>
            images === null ? (
              <SkeletonDocument />
            ) : (
              <DocumentEditor
                documentId={docId}
                readOnly={reading || readOnly}
                readOnlyReason={readOnlyReasonOf({
                  trashed: trashedTitle !== null,
                  readOnly,
                  reading,
                })}
                outlineOverlay={outlineOverlay}
                images={images}
                comments={comments}
              />
            )
          }
        </PageFrame>
      </div>
    </DocSessionProvider>
  );
});
