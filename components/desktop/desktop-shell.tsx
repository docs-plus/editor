"use client";

/**
 * The packaged app's window (P2.7 on desktop, UX §4.1, §4.5): the shared
 * files sidebar beside the main area, which shows one place, a document or
 * a list (Recent, Pinned, Library, a folder, a tag, Trash). The
 * composition root (`desktop-root.tsx`) hands it the `DocSession`, the
 * SQLite `LibraryIndex` and the bridge calls; this file imports neither
 * adapter (architecture §3.3).
 *
 * Opening a document (sidebar, Quick Open, a list, ⌘N) opens it through
 * the session first and switches the editor only once it loaded, so a
 * document another window holds (`already_open`: main brings that window
 * forward) or one that is gone never replaces what this window shows.
 * Window tabs, Back and Forward come later; until then "open in a new
 * tab" opens in this window.
 *
 * The packaged app passes {@link WindowChrome} (P2.9a): the title bar row,
 * the native menu's intents and state, the window title, and ⌘ / Ctrl +
 * wheel for Text size (`window-chrome.ts`).
 *
 * The Playground (OB1, onboarding design §1.3): a fixed teaching document
 * in its own sidebar row, never in the library's lists, filled the first
 * time it opens empty (`playground.ts`). The first run opens it behind the
 * welcome sheet (§1.1).
 */
import "./desktop-shell.css";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type { DocumentComments } from "@/components/document-editor/comments-mount";
import { DocumentEditor } from "@/components/document-editor/document-editor";
import type { ImageStoreHost } from "@/components/document-editor/image-store-host";
import {
  type LibraryFileActions,
  type LibraryPlace,
  LibraryProvider,
  useLibrary,
} from "@/components/library/library-context";
import { LibraryList, placeTitle } from "@/components/library/library-list";
import { LibrarySidebar } from "@/components/library/library-sidebar";
import { ShortcutSheetLoader } from "@/components/shortcut-sheet/shortcut-sheet-loader";
import { StatusPill } from "@/components/smart-toolbar/status-pill";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { announce } from "@/lib/announce";
import type { LiveAssets } from "@/lib/assets/live-assets";
import { authorIdFor } from "@/lib/comments/author-id";
import { emitUiIntent } from "@/lib/editor-actions/ui-intents";
import { FileTextIcon, FlaskConicalIcon } from "@/lib/icons";
import type { ImportReport } from "@/lib/import/report";
import {
  isBackKey,
  isQuickOpenKey,
  type OpenTarget,
} from "@/lib/library/library-keys";
import { entryTitle } from "@/lib/library/tree-rows";
import { docHref } from "@/lib/links/doc-link";
import type { PeekLink } from "@/lib/links/link-details";
import type { PickerHeading } from "@/lib/links/link-picker-model";
import type { BacklinkSource } from "@/lib/platform/backlinks";
import type { DesktopFiles, ImportJob } from "@/lib/platform/desktop-files";
import type { DocHandle, DocSession } from "@/lib/platform/doc-session";
import { DocSessionProvider } from "@/lib/platform/doc-session-context";
import {
  type DocVersions,
  VERSION_HISTORY_EVENT,
} from "@/lib/platform/doc-versions";
import type { LibraryIndex } from "@/lib/platform/document-index";
import {
  requestSendCopy,
  SEND_COPY_EVENT,
  type SendCopyDetail,
} from "@/lib/platform/send-copy";
import { subscribeDocWidths } from "@/lib/prefs/doc-width";
import { subscribePrefs } from "@/lib/prefs/store-web";
import { cycleRegion, trackRegionFocus } from "@/lib/region-focus";
import { subscribeChoices } from "@/lib/remembered-choice";
import { isMac } from "@/lib/shortcuts";
import { TEMPLATE_EVENT } from "@/lib/templates/events";

import {
  BackupsHealth,
  useBackupsPill,
  useMainNotices,
} from "./backups-health";
import { DesktopLinkedFrom } from "./desktop-linked-from";
import type { DesktopLinks } from "./desktop-links";
import { DesktopTitlebar } from "./desktop-titlebar";
import { type TrashAtOpen, trashedEntry, useDocListing } from "./doc-listing";
import { DocPageFrame } from "./doc-page-frame";
import { ExportPill } from "./export-pill";
import type { ExportMeta } from "./file-actions";
import { revealLabel } from "./file-words";
import {
  REMOTE_IMAGES_BANNER_COPY,
  RemoteImagesBanner,
} from "./remote-images-banner";
import type { OpenOutcome } from "./restore-version";
import { FirstSyncGate, type JoinWait } from "./share/first-sync-gate";
import type { OpenLinkDialog as OpenLinkDialogType } from "./share/open-link-dialog";
import { ShareControl } from "./share/share-control";
import { useDocComments } from "./share/use-doc-comments";
import { useLiveShare } from "./share/use-live-share";
import type { CommentsNow } from "./version-history";
import {
  installSettingsKey,
  installWheelTextSize,
  menuStateOf,
  runMenuIntent,
  type WindowChrome,
  windowTitle,
} from "./window-chrome";

/** Below this width the sidebar is an overlay (UX §4.5). */
const NARROW = 720;

/** localStorage: the document this install showed last (a new window reopens it). */
const LAST_DOC_KEY = "tinydocy-desktop-default-doc";
/** Show in Finder says "Preparing the backup file…" after this long (UX §5.6). */
const PREPARING_AFTER_MS = 400;

export type DesktopView =
  | {
      kind: "doc";
      id: string;
      /**
       * The document has remote images waiting for consent: the banner
       * shows with it (decided at open, never inserted later).
       */
      imagesBlocked?: boolean;
    }
  | { kind: "place"; place: LibraryPlace; focus: boolean }
  | { kind: "none" };

export interface DesktopShellProps {
  session: DocSession;
  index: LibraryIndex;
  /** The document main opened this window for (`app.hello`), if any. */
  initialDocId: string | null;
  /** Resolves once the index's accepted writes reached storage. */
  written(): Promise<void>;
  /** Resolves once the index's first load is in. */
  loaded: Promise<void>;
  /** Opens a document in its own window (`app.openWindow`). */
  openInNewWindow(id: string): void;
  /** The native window chrome (the packaged app only). */
  chrome?: WindowChrome;
  /** Import, export, daily snapshots and Show in Finder (P2.8b). */
  files?: DesktopFiles;
  /**
   * The window now shows `id`, or a list when null (`app.showDocument`),
   * so a reload or a renderer crash reopens what it shows rather than the
   * window's first document.
   */
  showDocument?(id: string | null): void;
  /** The library's image store (P2.6b): `asset:` images and stored uploads. */
  images?: ImageStoreHost;
  /** The link card's details for a closed document (`index.linkPeek`, LK4). */
  linkPeek?: PeekLink;
  /** Linked from's rows (LK4): the library's derived `links`. */
  backlinks?: BacklinkSource;
  /** Version history (P4.8): each document's saved versions. */
  versions?: DocVersions;
  /**
   * One document's headings from storage (`index.docHeadings`), for the
   * ⌘K picker's heading step on a closed document (LK2).
   */
  docHeadings?(docId: string): Promise<readonly PickerHeading[]>;
  /** The Playground and the first run (OB1); absent: neither. */
  onboarding?: DesktopOnboarding;
  /** The preload's bridge (the packaged app only): sharing (P4.4b). */
  bridge?: TinydocyBridge;
  /** Live documents' image fetching (P4.4d; the packaged app only). */
  liveAssets?: LiveAssets;
  /**
   * Storage's Trash answer at each load (`withTrashAtOpen`, #480): read
   * until the library's first load is in.
   */
  trashAtOpen?: TrashAtOpen;
}

export interface DesktopOnboarding {
  /** Show the welcome sheet (§1.1) over the Playground. */
  firstRun: boolean;
  /** The Playground's document; null when the library can't be written. */
  playgroundId: string | null;
  /** The welcome sheet was answered (`meta('first_run_done')`). */
  done(): void;
  /** The sheet's Change… (backups live in Settings › Storage). */
  openStorageSettings(): void;
  /** The release the What's New pill names ("1.4"), or null (OB3). */
  whatsNew?: string | null;
  /** The pill showed: main records this version as seen. */
  whatsNewShown?(): void;
  /** The pill's What's New: Help › What's New. */
  openWhatsNew?(): void;
}

type TemplateModules = [
  typeof import("./template-dialogs"),
  typeof import("./templates"),
];

type TemplateDialog =
  | { kind: "picker" }
  | { kind: "save"; docId: string; title: string }
  | { kind: "manage"; selectedId: string | null }
  | null;

type OnboardingModules = [
  typeof import("./onboarding-dialogs"),
  typeof import("./playground"),
];

/** The teaching document's key glyphs follow the OS. */
function teachingPlatform(
  chrome: WindowChrome | null,
): "darwin" | "win32" | "linux" {
  if (chrome) return chrome.platform;
  return isMac() ? "darwin" : "linux";
}

type FileActionsModule = typeof import("./file-actions");

type FileModules = [
  typeof import("./file-actions"),
  typeof import("./file-dialogs"),
];

type FileDialog =
  | { kind: "snapshots"; docId: string; title: string }
  | {
      kind: "export-comments";
      title: string;
      threads: number;
      /** `true`: with comments; `false`: without; `null`: cancelled. */
      answer: (include: boolean | null) => void;
    }
  | null;

/** An import waiting for, or in, the import flow (IM1). */
type QueuedImport = { key: number; job: ImportJob; folderId: string | null };

function readLastDoc(): string | null {
  try {
    return localStorage.getItem(LAST_DOC_KEY);
  } catch {
    return null;
  }
}

function writeLastDoc(id: string): void {
  try {
    localStorage.setItem(LAST_DOC_KEY, id);
  } catch {
    // Without storage a new window shows Recent instead; nothing is lost.
  }
}

/**
 * Opens `id` through the session and waits until it loaded (true) or
 * could not be (false, the handle released). On true the caller owns the
 * handle and releases it once the editor holds its own.
 */
export function loadThrough(
  session: DocSession,
  id: string,
): Promise<{ handle: DocHandle; ok: boolean; code: string | null }> {
  const handle = session.open(id);
  return new Promise((resolve) => {
    let stop = () => {};
    const check = () => {
      const state = handle.getState();
      if (state.ready) {
        stop();
        resolve({ handle, ok: true, code: null });
      } else if (state.error) {
        stop();
        handle.release();
        resolve({ handle, ok: false, code: state.error.code });
      }
    };
    stop = handle.subscribe(check);
    check();
  });
}

/**
 * The link host for this window (LK2): one lazy chunk, created once per
 * index. Undefined while it loads, null when it couldn't (documents then
 * open without document links).
 */
function useDesktopLinks(
  index: LibraryIndex,
  docHeadings: DesktopShellProps["docHeadings"],
  peek: DesktopShellProps["linkPeek"],
  openDocument: (id: string) => Promise<OpenOutcome>,
): DesktopLinks | null | undefined {
  const [links, setLinks] = useState<DesktopLinks | null | undefined>();
  const open = useRef(openDocument);
  open.current = openDocument;
  useEffect(() => {
    let live = true;
    let made: DesktopLinks | null = null;
    import("./desktop-links").then(
      ({ createDesktopLinks }) => {
        if (!live) return;
        made = createDesktopLinks({
          index,
          docHeadings,
          peek,
          open: async (id) => (await open.current(id)) === "opened",
        });
        setLinks(made);
      },
      () => {
        if (live) setLinks(null);
      },
    );
    return () => {
      live = false;
      made?.dispose();
    };
  }, [index, docHeadings, peek]);
  return links;
}

function useNarrow(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener("resize", onChange);
      return () => window.removeEventListener("resize", onChange);
    },
    () => window.innerWidth < NARROW,
    () => false,
  );
}

/** ⌘S / Ctrl+S, which has nothing to save (onboarding §2.1 `save-key`). */
function isSaveKey(event: KeyboardEvent, mac: boolean): boolean {
  const primary = mac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  return (
    primary &&
    !event.shiftKey &&
    !event.altKey &&
    (event.key.toLowerCase() === "s" || event.code === "KeyS")
  );
}

/** ⌘N / Ctrl+N: New Document (UX §4.6), by the fixed rule. */
function isNewDocumentKey(event: KeyboardEvent, mac: boolean): boolean {
  const primary = mac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  return (
    primary &&
    !event.shiftKey &&
    !event.altKey &&
    (event.key.toLowerCase() === "n" || event.code === "KeyN")
  );
}

export function DesktopShell(props: DesktopShellProps) {
  const {
    session,
    index,
    initialDocId,
    written,
    loaded,
    openInNewWindow,
    chrome = null,
    files,
    showDocument,
    images,
    backlinks,
    versions,
    docHeadings,
    linkPeek,
    onboarding,
    bridge,
    liveAssets,
    trashAtOpen,
  } = props;
  const playgroundId = onboarding?.playgroundId ?? null;
  const narrow = useNarrow();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  /** Wide windows: the person hid the sidebar (the title bar's ▤, ⌃⌘S). */
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [view, setView] = useState<DesktopView>({ kind: "none" });
  /**
   * The document this window shows, set with every view change before the
   * render, so a restore can tell the person moved on (#216 review).
   */
  const shownDoc = useRef<string | null>(null);
  /** The latest open wins: an older one that finishes later is dropped. */
  const serial = useRef(0);
  /** The person opened something: the first-place fallback stands down. */
  const acted = useRef(false);

  /**
   * Opens `id` in this window. "superseded" when a newer open replaced
   * this one before it finished (#216 review): the caller must not act on
   * what is on screen then.
   */
  const openDocument = useCallback(
    async (id: string, quiet = false): Promise<OpenOutcome> => {
      serial.current += 1;
      const mine = serial.current;
      // A document created a moment ago is written first (`index.create`
      // answers before storage has it).
      await written().catch(() => undefined);
      const result = await loadThrough(session, id);
      if (!result.ok) {
        // `already_open`: main brought the window that has it forward.
        if (result.code === "already_open") return "already_open";
        // Quiet only for one that is gone; any other failure is said.
        if (mine === serial.current && !(quiet && result.code === "not_found"))
          announce("Couldn't open that document.");
        return mine === serial.current ? "failed" : "superseded";
      }
      const imagesBlocked =
        (await images?.remoteImages
          ?.blocked(id, result.handle.doc)
          .catch(() => false)) ?? false;
      // The editor opens its own handle on the same session; this one
      // goes once it has (release waits a second before closing).
      requestAnimationFrame(() => result.handle.release());
      if (mine !== serial.current) return "superseded";
      writeLastDoc(id);
      shownDoc.current = id;
      showDocument?.(id);
      setView({ kind: "doc", id, imagesBlocked });
      return "opened";
    },
    [session, written, showDocument, images],
  );

  /** The banner's Load Images: the consent is saved, the banner goes. */
  const loadImages = useCallback(
    async (id: string): Promise<boolean> => {
      const saved = (await images?.remoteImages?.allowAll(id)) ?? false;
      if (!saved) {
        announce(REMOTE_IMAGES_BANNER_COPY.failed);
        return false;
      }
      setView((current) =>
        current.kind === "doc" && current.id === id
          ? { ...current, imagesBlocked: false }
          : current,
      );
      return true;
    },
    [images],
  );

  const links = useDesktopLinks(index, docHeadings, linkPeek, openDocument);

  // The Playground's chunk (the teaching document, the dialogs) loads
  // only in a window that has a Playground.
  const [onboardingUi, setOnboardingUi] = useState<OnboardingModules[0] | null>(
    null,
  );
  const onboardingModules = useRef<Promise<OnboardingModules> | null>(null);
  const loadOnboarding = useCallback(() => {
    onboardingModules.current ??= Promise.all([
      import("./onboarding-dialogs"),
      import("./playground"),
    ]).then((modules) => {
      setOnboardingUi(modules[0]);
      return modules;
    });
    return onboardingModules.current;
  }, []);
  const playgroundHost = useMemo(
    () => ({ platform: teachingPlatform(chrome), images }),
    [chrome, images],
  );
  const [welcome, setWelcome] = useState(onboarding?.firstRun === true);
  const [resetAsked, setResetAsked] = useState(false);

  /**
   * Fills an empty Playground, then opens it (false if it can't, or if
   * `stale` says the person moved on while it was being filled).
   */
  const openPlayground = useCallback(
    async (stale: () => boolean = () => false): Promise<boolean> => {
      if (!playgroundId) return false;
      const [, playground] = await loadOnboarding();
      await playground
        .seedPlayground(session, playgroundId, playgroundHost)
        .catch(() => false);
      if (stale()) return false;
      return (await openDocument(playgroundId)) === "opened";
    },
    [loadOnboarding, openDocument, playgroundHost, playgroundId, session],
  );

  // The first place: the Playground on the first run; else main's
  // document, else the last one shown, else the Playground when the
  // library is empty (a new document when there is none), else Recent.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const settled = () => cancelled || acted.current;
      if (onboarding?.firstRun && (await openPlayground(settled))) return;
      // Tried on their own, so one that is gone (deleted, or a reinstall's
      // old id) falls back quietly instead of saying it couldn't open.
      for (const id of new Set([initialDocId, readLastDoc()])) {
        if (settled()) return;
        if (id && (await openDocument(id, true)) === "opened") return;
      }
      await loaded.catch(() => undefined);
      if (settled()) return;
      const library = index.snapshot();
      if (library.ready && library.items.length === 0) {
        if (await openPlayground(settled)) return;
        if (settled()) return;
        const entry = index.create({ title: "" });
        if (entry) {
          await openDocument(entry.id);
          return;
        }
      }
      setView((current) =>
        current.kind === "none"
          ? { kind: "place", place: { kind: "recent" }, focus: false }
          : current,
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [
    initialDocId,
    index,
    loaded,
    openDocument,
    onboarding?.firstRun,
    openPlayground,
  ]);

  const onOpenDocument = useCallback(
    (id: string, target: OpenTarget) => {
      acted.current = true;
      if (target === "window") {
        openInNewWindow(id);
        return;
      }
      if (narrow) setSidebarOpen(false);
      void openDocument(id).then((opened) => {
        if (opened !== "opened") return;
        // After an open, focus goes to the editor (UX §8.2).
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            document
              .querySelector<HTMLElement>('.tiptap[contenteditable="true"]')
              ?.focus(),
          ),
        );
      });
    },
    [narrow, openDocument, openInNewWindow],
  );

  // File operations (P2.8b): the flows and dialogs are one lazy chunk,
  // fetched on first use.
  const [fileDialog, setFileDialog] = useState<FileDialog>(null);
  const [dialogs, setDialogs] = useState<FileModules[1] | null>(null);
  const fileModules = useRef<Promise<FileModules> | null>(null);
  const loadFileModules = useCallback(() => {
    fileModules.current ??= Promise.all([
      import("./file-actions"),
      import("./file-dialogs"),
    ]).then((modules) => {
      setDialogs(modules[1]);
      return modules;
    });
    return fileModules.current;
  }, []);

  // Imports (IM1): one at a time through the lazy import flow; a job that
  // arrives meanwhile (Open With) waits its turn.
  const [imports, setImports] = useState<QueuedImport[]>([]);
  const [importFlow, setImportFlow] = useState<
    typeof import("./desktop-import") | null
  >(null);
  const importKey = useRef(0);
  const runImport = useCallback(
    async (job: ImportJob, folderId: string | null) => {
      if (!files) return;
      acted.current = true;
      try {
        setImportFlow(await import("./desktop-import"));
      } catch {
        announce("Couldn't import those files.");
        return;
      }
      importKey.current += 1;
      const key = importKey.current;
      setImports((queue) => [...queue, { key, job, folderId }]);
    },
    [files],
  );
  const onImportFinished = useCallback(
    (report: ImportReport | null) => {
      setImports((queue) => queue.slice(1));
      if (!report) return;
      // One document (or the one you already had) opens in this window.
      const single =
        report.imported.length + report.existing.length === 1
          ? (report.imported[0]?.id ?? report.existing[0])
          : null;
      if (single) void openDocument(single);
    },
    [openDocument],
  );

  const fileActions = useMemo<LibraryFileActions | null>(() => {
    if (!files) return null;
    /**
     * Opens `id` through this window's session (a document another window
     * holds is refused: it is exported from there), runs on its
     * state with its library details (`run`), and releases it. `verb` names the
     * action in the messages.
     */
    const withDocument = async (
      id: string,
      verb: "Export" | "Copy" | "Share",
      run: (
        actions: FileActionsModule,
        doc: DocHandle["doc"],
        meta: ExportMeta,
      ) => Promise<void>,
    ) => {
      const [actions] = await loadFileModules();
      const library = index.snapshot();
      const entry = library.items.find((doc) => doc.id === id);
      const title = entry ? entryTitle(entry) : "Untitled";
      const opened = await loadThrough(session, id);
      if (!opened.ok) {
        announce(
          opened.code === "already_open"
            ? `“${title}” is open in another window. ${verb} it from there.`
            : `Couldn't ${verb.toLowerCase()} that document.`,
        );
        return;
      }
      try {
        const tagNames = new Map(library.tags.map((tag) => [tag.id, tag.name]));
        await run(actions, opened.handle.doc, {
          title,
          tags: (entry?.tagIds ?? [])
            .map((tagId) => tagNames.get(tagId))
            .filter((name): name is string => Boolean(name)),
          createdAt: entry?.createdAt ?? null,
          modifiedAt: entry?.modifiedAt ?? null,
        });
      } catch {
        announce(`Couldn't ${verb.toLowerCase()} “${title}”.`);
      } finally {
        opened.handle.release();
      }
    };
    return {
      copyDocumentLink: (id) => {
        const entry = index.snapshot().items.find((doc) => doc.id === id);
        if (!entry?.linkKey) return;
        void import("@/lib/links/copy-link").then(({ copyDocLink }) =>
          copyDocLink(docHref(entry.linkKey as string), entryTitle(entry)).then(
            (ok) => announce(ok ? "Link copied" : "Couldn't copy the link."),
          ),
        );
      },
      importFiles: (folderId) => {
        void files
          .pickImport()
          .then((job) => (job ? runImport(job, folderId) : undefined))
          .catch(() => announce("Couldn't import those files."));
      },
      importFolder: (folderId) => {
        void files
          .pickImportFolder()
          .then((job) => (job ? runImport(job, folderId) : undefined))
          .catch(() => announce("Couldn't import that folder."));
      },
      exportDocument: (id, format) => {
        void withDocument(id, "Export", async (actions, doc, meta) => {
          // Send a copy strips comments unless asked (comments §6.4).
          const threads = format === "tinydoc" ? actions.countThreads(doc) : 0;
          const includeComments =
            threads > 0
              ? await new Promise<boolean | null>((answer) =>
                  setFileDialog({
                    kind: "export-comments",
                    title: meta.title,
                    threads,
                    answer,
                  }),
                )
              : false;
          if (includeComments === null) return;
          const request = await actions.exportRequest(id, doc, format, meta, {
            includeComments,
          });
          const saved = await files.exportFile(request);
          if (!saved.saved) {
            if (saved.tooLarge)
              announce(actions.tooLargeMessage(meta.title, saved.tooLarge));
            return;
          }
          announce(actions.exportedMessage(saved.name, saved.missingImages), {
            action: {
              label: actions.revealLabel(),
              run: () => void files.reveal({ token: saved.token }),
            },
          });
        });
      },
      copyMarkdown: (id) => {
        void withDocument(id, "Copy", async (actions, doc) => {
          await actions.copyMarkdown(doc);
          announce(actions.copiedMessage(), { done: true });
        });
      },
      ...(isMac()
        ? {
            shareDocument: (id: string) => {
              void withDocument(id, "Share", async (actions, doc, meta) => {
                const request = await actions.exportRequest(
                  id,
                  doc,
                  "html",
                  meta,
                );
                const shared = await files.shareFile({
                  name: request.name,
                  data: request.data,
                });
                const message = shared.tooLarge
                  ? actions.tooLargeMessage(meta.title, shared.tooLarge)
                  : shared.shown
                    ? actions.sharedMessage(shared.missingImages)
                    : actions.shareFailedMessage(meta.title);
                if (message) announce(message);
              });
            },
          }
        : {}),
      ...(files.revealBackup
        ? {
            revealBackup: {
              label: revealLabel(),
              run: (id: string) => {
                const reveal = files.revealBackup;
                if (!reveal) return;
                // "Preparing the backup file…" only when it takes a while.
                const slow = window.setTimeout(
                  () => announce("Preparing the backup file…"),
                  PREPARING_AFTER_MS,
                );
                void reveal(id)
                  .then((outcome) => {
                    if (outcome === "gone")
                      announce("That document isn't in your library.");
                    if (outcome === "failed")
                      announce(
                        "The backup file couldn't be made. TinyDocy tries again soon.",
                      );
                  })
                  .catch(() => announce("The backup file couldn't be shown."))
                  .finally(() => window.clearTimeout(slow));
              },
            },
          }
        : {}),
      openSnapshots: (id) => {
        void loadFileModules().then(() => {
          const entry = index.snapshot().items.find((doc) => doc.id === id);
          setFileDialog({
            kind: "snapshots",
            docId: id,
            title: entry ? entryTitle(entry) : "",
          });
        });
      },
    };
  }, [files, index, loadFileModules, runImport, session]);

  // Version history (P4.8): its own lazy chunk and dialog.
  const [historyDialog, setHistoryDialog] = useState<{
    docId: string;
    title: string;
  } | null>(null);
  const [history, setHistory] = useState<
    typeof import("./version-history") | null
  >(null);
  const libraryFileActions = useMemo<LibraryFileActions | null>(() => {
    if (!versions) return fileActions;
    return {
      ...fileActions,
      openVersions: (id) => {
        void import("./version-history").then(
          (module) => {
            setHistory(module);
            const entry = index.snapshot().items.find((doc) => doc.id === id);
            setHistoryDialog({
              docId: id,
              title: entry ? entryTitle(entry) : "",
            });
          },
          () => announce("Couldn't open the version history. Try again."),
        );
      },
    };
  }, [fileActions, index, versions]);

  // Files opened with the app (Open With, argv): main keeps them as jobs
  // until this window takes them, at start and on each nudge.
  useEffect(() => {
    if (!files) return;
    const take = () => {
      void files.takeOffered().then(
        async (jobs) => {
          for (const job of jobs) await runImport(job, null);
        },
        () => undefined,
      );
    };
    take();
    return files.onImportRequested(take);
  }, [files, runImport]);

  // A list (Recent, Trash…): main forgets the document, so a reload or a
  // crash doesn't bring back one the person has left.
  const showingList = view.kind === "place";
  useEffect(() => {
    if (showingList) showDocument?.(null);
  }, [showingList, showDocument]);

  // What's New (OB3): once per window, 10 s after its first document is on
  // screen and never while the welcome sheet is up; a later trip through a
  // list never shows it again (`whatsNewOnce`).
  const whatsNew = onboarding?.whatsNew ?? null;
  const showingDoc = view.kind === "doc";
  const [pillReady, setPillReady] = useState(false);
  const whatsNewPill = useRef<ReturnType<
    typeof import("./whats-new-pill")["whatsNewOnce"]
  > | null>(null);
  useEffect(() => {
    if (!whatsNew || !onboarding) return;
    let disposed = false;
    void import("./whats-new-pill").then(({ whatsNewOnce }) => {
      if (disposed) return;
      whatsNewPill.current = whatsNewOnce({
        release: whatsNew,
        open: () => onboarding.openWhatsNew?.(),
        onShown: () => onboarding.whatsNewShown?.(),
      });
      setPillReady(true);
    });
    return () => {
      disposed = true;
      whatsNewPill.current?.dispose();
      whatsNewPill.current = null;
    };
  }, [whatsNew, onboarding]);
  useEffect(() => {
    if (pillReady && showingDoc && !welcome) whatsNewPill.current?.arm();
  }, [pillReady, showingDoc, welcome]);

  const finishWelcome = useCallback(() => {
    setWelcome(false);
    onboarding?.done();
    // No hint in the first minute after the sheet (§2.1).
    void import("@/lib/hints").then(({ holdHints }) => holdHints());
  }, [onboarding]);

  // Start Writing (§1.2): "Untitled" at the Library root, caret in its
  // empty title. The Playground stays in its sidebar row.
  const startWriting = useCallback(() => {
    finishWelcome();
    acted.current = true;
    const entry = index.create({ title: "" });
    if (!entry) return;
    void openDocument(entry.id).then(async (opened) => {
      if (opened !== "opened") return;
      const { waitForEditor } = await import("./restore-version");
      const editor = await waitForEditor(
        entry.id,
        5_000,
        () => shownDoc.current === entry.id,
      );
      // Position 1 is inside the title heading, the document's first node.
      if (editor && editor !== "moved")
        editor.chain().focus().setTextSelection(1).run();
    });
  }, [finishWelcome, index, openDocument]);

  // Explore the Playground (§1.2): the caret at the start of its first
  // section.
  const explorePlayground = useCallback(() => {
    finishWelcome();
    if (!playgroundId) return;
    void import("./restore-version").then(async ({ waitForEditor }) => {
      const editor = await waitForEditor(
        playgroundId,
        5_000,
        () => shownDoc.current === playgroundId,
      );
      if (!editor || editor === "moved") return;
      let at: number | null = null;
      editor.state.doc.forEach((node, offset) => {
        if (
          at === null &&
          node.type.name === "heading" &&
          node.attrs.level === 2
        )
          at = offset + 1;
      });
      editor
        .chain()
        .focus()
        .setTextSelection(at ?? 1)
        .run();
    });
  }, [finishWelcome, playgroundId]);

  const resetPlayground = useCallback(() => {
    if (!playgroundId) return;
    acted.current = true;
    void loadOnboarding().then(([, playground]) =>
      playground.resetPlayground({
        id: playgroundId,
        host: playgroundHost,
        open: openDocument,
        isCurrent: () => shownDoc.current === playgroundId,
      }),
    );
  }, [loadOnboarding, openDocument, playgroundHost, playgroundId]);

  // Templates (TM1): the dialogs and flows are one lazy chunk.
  const [templateDialog, setTemplateDialog] = useState<TemplateDialog>(null);
  const [templateUi, setTemplateUi] = useState<TemplateModules | null>(null);
  const templateModules = useRef<Promise<TemplateModules> | null>(null);
  const loadTemplates = useCallback(() => {
    templateModules.current ??= Promise.all([
      import("./template-dialogs"),
      import("./templates"),
    ]).then((modules) => {
      setTemplateUi(modules);
      return modules;
    });
    return templateModules.current;
  }, []);
  const templateDeps = useMemo(
    () => ({ session, index, written }),
    [session, index, written],
  );
  const librarySnapshot = useSyncExternalStore(
    (onChange) => index.subscribe(onChange),
    () => index.snapshot(),
  );
  const templateList = librarySnapshot.templates;
  const templateIds = useMemo(
    () => new Set((templateList ?? []).map((t) => t.id)),
    [templateList],
  );
  const openTemplateDialog = useCallback(
    (dialog: TemplateDialog) => {
      void loadTemplates().then(() => setTemplateDialog(dialog));
    },
    [loadTemplates],
  );
  const startSaveAsTemplate = useCallback(() => {
    const id = shownDoc.current;
    if (!id || id === playgroundId || templateIds.has(id)) return;
    const entry = index.snapshot().items.find((doc) => doc.id === id);
    if (!entry) return;
    openTemplateDialog({ kind: "save", docId: id, title: entryTitle(entry) });
  }, [index, openTemplateDialog, playgroundId, templateIds]);
  const TemplateUi = templateUi?.[0] ?? null;
  const templateFlows = templateUi?.[1] ?? null;
  const placeFolder =
    view.kind === "place" && view.place.kind === "folder"
      ? view.place.id
      : null;
  /** Opens a new document and puts the caret at the end of its title. */
  const openAtTitleEnd = useCallback(
    async (id: string) => {
      if ((await openDocument(id)) !== "opened") return;
      const { waitForEditor } = await import("./restore-version");
      const editor = await waitForEditor(
        id,
        5_000,
        () => shownDoc.current === id,
      );
      if (!editor || editor === "moved") return;
      // A dialog opened meanwhile (the person asked for another template)
      // keeps its focus.
      if (document.querySelector('[role="dialog"]')) return;
      const title = editor.state.doc.firstChild;
      editor
        .chain()
        .focus()
        .setTextSelection(1 + (title?.content.size ?? 0))
        .run();
    },
    [openDocument],
  );

  // The palette's "New from template…" and "Save as template…" (TM1).
  useEffect(() => {
    const onTemplates = (event: Event) => {
      const action = (event as CustomEvent<string>).detail;
      if (action === "new") openTemplateDialog({ kind: "picker" });
      else if (action === "save") startSaveAsTemplate();
    };
    window.addEventListener(TEMPLATE_EVENT, onTemplates);
    return () => window.removeEventListener(TEMPLATE_EVENT, onTemplates);
  }, [openTemplateDialog, startSaveAsTemplate]);

  const askReset = useCallback(() => {
    void loadOnboarding().then(() => setResetAsked(true));
  }, [loadOnboarding]);

  const onOpenPlace = useCallback(
    (place: LibraryPlace, _target: OpenTarget) => {
      acted.current = true;
      serial.current += 1;
      // A list opened from the keyboard takes focus.
      const focus = document.activeElement?.matches(":focus-visible") ?? false;
      shownDoc.current = null;
      setView({ kind: "place", place, focus });
      if (narrow) setSidebarOpen(false);
    },
    [narrow],
  );

  return (
    <DocSessionProvider value={session}>
      <LibraryProvider
        index={index}
        onOpenDocument={onOpenDocument}
        onOpenPlace={onOpenPlace}
        activeDocumentId={view.kind === "doc" ? view.id : null}
        fileActions={libraryFileActions}
      >
        <ShellLayout
          view={view}
          images={images}
          loadImages={loadImages}
          links={links}
          narrow={narrow}
          sidebarOpen={sidebarOpen}
          setSidebarOpen={setSidebarOpen}
          sidebarHidden={sidebarHidden}
          setSidebarHidden={setSidebarHidden}
          chrome={chrome}
          playgroundId={playgroundId}
          templateIds={templateIds}
          templates={{
            newFromTemplate: () => openTemplateDialog({ kind: "picker" }),
            manageTemplates: () =>
              openTemplateDialog({ kind: "manage", selectedId: null }),
            saveAsTemplate: startSaveAsTemplate,
          }}
          openPlayground={() => {
            acted.current = true;
            if (narrow) setSidebarOpen(false);
            void openPlayground();
          }}
          resetPlayground={askReset}
          bridge={bridge}
          liveAssets={liveAssets}
          session={session}
          trashAtOpen={trashAtOpen}
        />
        {/* Portals into the document's page card, after the last block. */}
        {view.kind === "doc" && backlinks ? (
          <DesktopLinkedFrom
            key={view.id}
            docId={view.id}
            index={index}
            source={backlinks}
          />
        ) : null}
        {/* Over the Playground, once it is on screen (§1.1). */}
        {onboardingUi &&
        welcome &&
        view.kind === "doc" &&
        view.id === playgroundId ? (
          <onboardingUi.WelcomeSheet
            platform={playgroundHost.platform}
            onStartWriting={startWriting}
            onExplore={explorePlayground}
            onChangeBackups={() => onboarding?.openStorageSettings()}
          />
        ) : null}
        {TemplateUi && templateFlows && templateDialog?.kind === "picker" ? (
          <TemplateUi.TemplatePicker
            templates={index.snapshot().templates ?? []}
            recent={templateFlows.readRecentTemplates()}
            loadContent={(source) =>
              templateFlows.templateContent(templateDeps, source)
            }
            onClose={() => setTemplateDialog(null)}
            onManage={() =>
              setTemplateDialog({ kind: "manage", selectedId: null })
            }
            onCreate={(source) => {
              setTemplateDialog(null);
              acted.current = true;
              void templateFlows
                .createFromTemplate(templateDeps, source, placeFolder)
                .then((id) => (id ? openAtTitleEnd(id) : undefined));
            }}
            onEditCopy={(starterId) => {
              setTemplateDialog(null);
              acted.current = true;
              void templateFlows
                .copyStarter(templateDeps, starterId)
                .then((id) => (id ? openAtTitleEnd(id) : undefined));
            }}
          />
        ) : null}
        {TemplateUi && templateFlows && templateDialog?.kind === "save" ? (
          <TemplateUi.SaveTemplateDialog
            title={templateDialog.title}
            onClose={() => setTemplateDialog(null)}
            onSave={(name) => {
              void templateFlows.saveAsTemplate(
                templateDeps,
                templateDialog.docId,
                name,
                (id) => openTemplateDialog({ kind: "manage", selectedId: id }),
              );
            }}
          />
        ) : null}
        {TemplateUi && templateDialog?.kind === "manage" ? (
          <TemplateUi.ManageTemplatesDialog
            templates={index.snapshot().templates ?? []}
            selectedId={templateDialog.selectedId}
            onClose={() => setTemplateDialog(null)}
            onOpen={(id) => {
              setTemplateDialog(null);
              acted.current = true;
              void openDocument(id);
            }}
            onTrash={(id) => {
              const title =
                index.snapshot().templates?.find((t) => t.id === id)?.title ??
                "";
              void index.trashTemplate?.(id).then((ok) => {
                if (ok) announce(`Moved “${title || "Untitled"}” to Trash.`);
                setTemplateDialog({ kind: "manage", selectedId: null });
              });
            }}
          />
        ) : null}
        {onboardingUi && resetAsked ? (
          <onboardingUi.ResetPlaygroundDialog
            onReset={resetPlayground}
            onClose={() => setResetAsked(false)}
          />
        ) : null}
        {importFlow && files && imports[0] ? (
          <importFlow.DesktopImport
            key={imports[0].key}
            job={imports[0].job}
            folderId={imports[0].folderId}
            files={files}
            index={index}
            written={written}
            openDocument={(id) => void openDocument(id)}
            showFolder={(id) => onOpenPlace({ kind: "folder", id }, "current")}
            onFinished={onImportFinished}
          />
        ) : null}
        {dialogs && files && fileDialog?.kind === "export-comments" ? (
          <dialogs.ExportCommentsDialog
            title={fileDialog.title}
            threads={fileDialog.threads}
            onAnswer={(include) => {
              fileDialog.answer(include);
              setFileDialog(null);
            }}
          />
        ) : null}
        {dialogs && files && fileDialog?.kind === "snapshots" ? (
          <dialogs.SnapshotsDialog
            files={files}
            docId={fileDialog.docId}
            title={fileDialog.title}
            onClose={() => setFileDialog(null)}
            onRestore={({ date, json }) => {
              const { docId, title } = fileDialog;
              acted.current = true;
              void import("./restore-version").then(({ restoreVersion }) =>
                restoreVersion({
                  docId,
                  title,
                  date,
                  json,
                  open: openDocument,
                  isCurrent: () => shownDoc.current === docId,
                }),
              );
            }}
          />
        ) : null}
        {history && versions && historyDialog ? (
          <history.VersionHistoryDialog
            versions={versions}
            docId={historyDialog.docId}
            title={historyDialog.title}
            beforeSave={() => session.flush()}
            commentsNow={(docId) => commentsNow(session, bridge, docId)}
            onClose={() => setHistoryDialog(null)}
            onRestore={(version, json, comments) => {
              const { docId, title } = historyDialog;
              acted.current = true;
              void import("./restore-version").then(({ restoreVersion }) =>
                restoreVersion({
                  docId,
                  title,
                  date: "",
                  json,
                  comments,
                  message: history.restoredVersionMessage(title, version),
                  open: openDocument,
                  isCurrent: () => shownDoc.current === docId,
                  // The text as it is now becomes an automatic version
                  // first, so the restore can be undone after this session.
                  beforeApply: async () => {
                    try {
                      await session.flush();
                      await versions.save(docId, null);
                      return true;
                    } catch {
                      announce(history.VERSION_COPY.keepFailed);
                      return false;
                    }
                  },
                }),
              );
            }}
          />
        ) : null}
      </LibraryProvider>
    </DocSessionProvider>
  );
}

/**
 * The document's comments as they are now, for Version History's "Also
 * bring back deleted comments" (C8), and who is asking: this device's
 * author id, whether it manages every thread (the sharer, or a Local
 * document's owner) and whether the document is a live share. Read from
 * this window's open copy (opened briefly if it isn't on screen), or null
 * when it can't be.
 */
async function commentsNow(
  session: DocSession,
  bridge: TinydocyBridge | undefined,
  docId: string,
): Promise<CommentsNow | null> {
  if (!bridge) return null;
  const handle = session.open(docId);
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const ready = await new Promise<boolean>((resolve) => {
      const check = () => {
        const state = handle.getState();
        if (state.error) resolve(false);
        else if (state.ready) resolve(true);
        else return false;
        return true;
      };
      if (check()) return;
      const off = handle.subscribe(() => {
        if (check()) off();
      });
      timer = setTimeout(() => {
        off();
        resolve(false);
      }, 10_000);
    });
    if (!ready) return null;
    // The window holds it now, so main answers its lineage and share.
    const identity = await bridge.invoke("doc.lineage", { docId });
    if (!identity.ok) return null;
    const { share } = identity.value;
    const { doc } = handle;
    return {
      comments: doc.share.has("comments")
        ? new Map(doc.getMap("comments").entries())
        : new Map(),
      myId: await authorIdFor(identity.value.lineage),
      manageAll: share === null || share.owner,
      live: share !== null,
    };
  } finally {
    if (timer) clearTimeout(timer);
    handle.release();
  }
}

/** The window's title: the document's, or the list's. */
function useViewTitle(view: DesktopView, playgroundId: string | null): string {
  const { snapshot } = useLibrary();
  if (view.kind === "place") return placeTitle(view.place, snapshot);
  if (view.kind === "doc" && view.id === playgroundId) return "Playground";
  const template =
    view.kind === "doc"
      ? snapshot.templates?.find((t) => t.id === view.id)
      : undefined;
  if (template) return entryTitle(template);
  if (view.kind === "doc") {
    const entry =
      snapshot.items.find((doc) => doc.id === view.id) ??
      snapshot.trashed?.find((doc) => doc.id === view.id);
    return entry ? entryTitle(entry) : "";
  }
  return "TinyDocy";
}

/**
 * The native menu's side of this window: runs its intents, and tells main
 * what it shows (check marks, radios, enablement) whenever that changes.
 */
function useNativeMenu(
  chrome: WindowChrome | null,
  shell: {
    hasDoc: boolean;
    sidebarShown: boolean;
    /** File › Import… works here (P2.8b's file actions exist). */
    canImport: boolean;
    /** The window shows the Playground (Document › Reset Playground…). */
    playground: boolean;
    /** Document › Save as Template… applies here (TM1). */
    canSaveTemplate: boolean;
    newDocument(): void;
    resetPlayground(): void;
    newFromTemplate(): void;
    manageTemplates(): void;
    saveAsTemplate(): void;
    quickOpen(): void;
    importFiles(): void;
    openLink(): void;
    importFolder(): void;
    toggleSidebar(): void;
    versionHistory(): void;
    /** File › Send a Copy ▸ works here (the window has file actions). */
    canExport: boolean;
  },
): void {
  const latest = useRef(shell);
  latest.current = shell;

  useEffect(() => {
    if (!chrome) return;
    return chrome.onMenuIntent((intent) =>
      runMenuIntent(intent, {
        newDocument: () => latest.current.newDocument(),
        quickOpen: () => latest.current.quickOpen(),
        importFiles: () => latest.current.importFiles(),
        openLink: () => latest.current.openLink(),
        importFolder: () => latest.current.importFolder(),
        toggleSidebar: () => latest.current.toggleSidebar(),
        versionHistory: () => latest.current.versionHistory(),
        // The same path as ⋯ › Send a Copy ▸: the shell's listener acts
        // on the document on screen.
        sendCopy: (kind) => requestSendCopy(kind),
        // As ⋯ › Print… runs it: once any open surface has gone.
        print: () =>
          void import("@/lib/print-images").then(({ printWhenClosed }) =>
            printWhenClosed(),
          ),
        resetPlayground: () => latest.current.resetPlayground(),
        newFromTemplate: () => latest.current.newFromTemplate(),
        manageTemplates: () => latest.current.manageTemplates(),
        saveAsTemplate: () => latest.current.saveAsTemplate(),
      }),
    );
  }, [chrome]);

  const {
    hasDoc,
    sidebarShown,
    canImport,
    canExport,
    playground,
    canSaveTemplate,
  } = shell;
  useEffect(() => {
    if (!chrome) return;
    let sent = "";
    const report = () => {
      const state = menuStateOf({
        hasDoc,
        sidebar: sidebarShown,
        canImport,
        canExport,
        playground,
        canSaveTemplate,
      });
      const json = JSON.stringify(state);
      if (json === sent) return;
      sent = json;
      chrome.reportMenuState(state);
    };
    report();
    const offPrefs = subscribePrefs(report);
    const offChoices = subscribeChoices(report);
    // This document's own width (Page Width ▸ checks it).
    const offWidths = subscribeDocWidths(report);
    // Reading mode is an attribute on <html> (`lib/prefs/reading-mode`).
    const observer = new MutationObserver(report);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-reading"],
    });
    return () => {
      offPrefs();
      offChoices();
      offWidths();
      observer.disconnect();
    };
  }, [
    chrome,
    hasDoc,
    sidebarShown,
    canImport,
    canExport,
    playground,
    canSaveTemplate,
  ]);

  useEffect(() => (chrome ? installWheelTextSize() : undefined), [chrome]);
  useEffect(
    () =>
      chrome
        ? installSettingsKey(
            () => chrome.openSettings(),
            chrome.platform === "darwin",
          )
        : undefined,
    [chrome],
  );
}

function ShellLayout({
  view,
  images,
  loadImages,
  links,
  narrow,
  sidebarOpen,
  setSidebarOpen,
  sidebarHidden,
  setSidebarHidden,
  chrome,
  playgroundId,
  templateIds,
  templates,
  openPlayground,
  resetPlayground,
  bridge,
  liveAssets,
  session,
  trashAtOpen,
}: {
  view: DesktopView;
  images?: ImageStoreHost;
  liveAssets?: LiveAssets;
  loadImages: (id: string) => Promise<boolean>;
  /** Undefined while the links chunk loads; null if it failed. */
  links: DesktopLinks | null | undefined;
  narrow: boolean;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  sidebarHidden: boolean;
  setSidebarHidden: (hidden: boolean) => void;
  chrome: WindowChrome | null;
  playgroundId: string | null;
  /** Templates open as documents, never listed (TM1). */
  templateIds: ReadonlySet<string>;
  templates: {
    newFromTemplate(): void;
    manageTemplates(): void;
    saveAsTemplate(): void;
  };
  openPlayground: () => void;
  resetPlayground: () => void;
  bridge?: TinydocyBridge;
  session: DocSession;
  trashAtOpen?: TrashAtOpen;
}) {
  const { actions, fileActions, snapshot, index } = useLibrary();
  const showSidebar = narrow ? sidebarOpen : !sidebarHidden;
  const toggleSidebar = useCallback(() => {
    if (narrow) setSidebarOpen(!sidebarOpen);
    else setSidebarHidden(!sidebarHidden);
  }, [narrow, sidebarOpen, sidebarHidden, setSidebarOpen, setSidebarHidden]);
  const title = useViewTitle(view, playgroundId);
  const showingPlayground = view.kind === "doc" && view.id === playgroundId;
  // One document's live sharing, kept by the shell, not the titlebar: a
  // resize or a platform without a titlebar never stops its sync.
  const live = useLiveShare(
    bridge,
    session,
    view.kind === "doc" ? view.id : null,
    (id) => actions.open(id),
    liveAssets,
    // A join cancelled before anything arrived: its empty copy goes to
    // Trash, and the window shows the library (P4.5, #440 review).
    (id) => {
      actions.openPlace({ kind: "library" });
      // A copy that can't go to Trash stays in the library, still empty.
      void index
        .trash([id])
        .then(
          ({ trashed }) => trashed.length > 0,
          () => false,
        )
        .then((trashed) =>
          announce(
            trashed
              ? "Stopped joining. The empty copy is in Trash."
              : "Stopped joining.",
          ),
        );
    },
  );
  const comments = useDocComments(
    bridge,
    session,
    view.kind === "doc" ? view.id : null,
    live,
  );
  // The chip's Show Comments (Paused, `comments_full`): the panel opens on
  // the document this window shows.
  const showComments = useCallback(() => {
    if (view.kind !== "doc") return;
    const docId = view.id;
    void import("./restore-version").then(({ editorOf }) => {
      const editor = editorOf(docId);
      if (editor) emitUiIntent(editor, { type: "comments.panel" });
    });
  }, [view]);
  const showingTemplate = view.kind === "doc" && templateIds.has(view.id);
  const platform = chrome?.platform ?? null;
  /** File › and ⋯ › Version History… for the document on screen (P4.8). */
  const versionHistory = useCallback(() => {
    if (view.kind === "doc") fileActions?.openVersions?.(view.id);
  }, [view, fileActions]);
  // File › Open Link… (P4.5): its dialog loads on first use.
  const [OpenLink, setOpenLink] = useState<typeof OpenLinkDialogType | null>(
    null,
  );
  const openLink = useCallback(() => {
    if (!bridge) return;
    void import("./share/open-link-dialog").then((module) =>
      setOpenLink(() => module.OpenLinkDialog),
    );
  }, [bridge]);

  useEffect(() => {
    if (platform) document.title = windowTitle(title, platform);
  }, [platform, title]);

  useBackupsPill(chrome);
  useMainNotices(chrome);

  // Into the folder on screen, else the library's top level (P2.8b).
  const placeFolder =
    view.kind === "place" && view.place.kind === "folder"
      ? view.place.id
      : null;

  useNativeMenu(chrome, {
    hasDoc: view.kind === "doc",
    sidebarShown: showSidebar,
    canImport: fileActions?.importFiles !== undefined,
    canExport: fileActions?.exportDocument !== undefined,
    playground: showingPlayground,
    // Not on the Playground, a template or a document in the Trash (§3.6).
    canSaveTemplate:
      view.kind === "doc" &&
      !showingPlayground &&
      !showingTemplate &&
      snapshot.items.some((doc) => doc.id === view.id),
    newDocument: () => actions.createDocumentHere(),
    resetPlayground,
    ...templates,
    quickOpen: () => actions.openQuickOpen(),
    importFiles: () => fileActions?.importFiles?.(placeFolder),
    importFolder: () => fileActions?.importFolder?.(placeFolder),
    openLink,
    toggleSidebar,
    versionHistory,
  });

  // The document's ⋯ › Version History… (a window event from the menu chunk).
  useEffect(() => {
    window.addEventListener(VERSION_HISTORY_EVENT, versionHistory);
    return () =>
      window.removeEventListener(VERSION_HISTORY_EVENT, versionHistory);
  }, [versionHistory]);

  // The document's ⋯ › Send a Copy ▸ (P2.8+): the same exports, copy and
  // Share… the library's item menu offers, for the document on screen.
  useEffect(() => {
    if (view.kind !== "doc" || !fileActions) return;
    const id = view.id;
    const onSendCopy = (event: Event) => {
      const { kind } = (event as CustomEvent<SendCopyDetail>).detail;
      if (kind === "copyMarkdown") fileActions.copyMarkdown?.(id);
      else if (kind === "share") fileActions.shareDocument?.(id);
      else fileActions.exportDocument?.(id, kind);
    };
    window.addEventListener(SEND_COPY_EVENT, onSendCopy);
    return () => window.removeEventListener(SEND_COPY_EVENT, onSendCopy);
  }, [view, fileActions]);

  useEffect(() => {
    const stop = trackRegionFocus(document.body);
    const onKeyDown = (event: KeyboardEvent) => {
      const mac = isMac();
      if (event.key === "F6") {
        event.preventDefault();
        const label = cycleRegion(document.body, event.shiftKey);
        if (label) announce(label);
      } else if (isQuickOpenKey(event, mac)) {
        event.preventDefault();
        actions.openQuickOpen();
      } else if (
        links &&
        !event.defaultPrevented &&
        !(
          event.target instanceof Element &&
          event.target.closest("[role=dialog]")
        ) &&
        isBackKey(event, mac)
      ) {
        event.preventDefault();
        void links.back();
      } else if (isNewDocumentKey(event, mac)) {
        event.preventDefault();
        actions.createDocumentHere();
      } else if (isSaveKey(event, mac)) {
        // Nothing to save: documents save as you type. The key is taken
        // so nothing else answers it, and says so once (OB2, §2.1).
        event.preventDefault();
        void import("@/lib/hints").then(({ showHintOnce, HINT_COPY }) =>
          showHintOnce("save-key", HINT_COPY["save-key"].desktop),
        );
      } else if (event.key === "Escape" && narrow && sidebarOpen) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      stop();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [actions, links, narrow, sidebarOpen, setSidebarOpen]);

  // Linux keeps its native frame: the row appears only when narrow, as in
  // the dev bridge.
  const titlebar = (platform !== null && platform !== "linux") || narrow;
  return (
    <div
      className="dk-shell"
      data-narrow={narrow ? "" : undefined}
      data-platform={platform ?? undefined}
    >
      {titlebar ? (
        <DesktopTitlebar
          platform={platform ?? "linux"}
          chrome={chrome}
          title={platform === null || platform === "linux" ? "" : title}
          sidebarShown={showSidebar}
          onToggleSidebar={toggleSidebar}
          trailing={
            <ShareControl
              live={live}
              title={title}
              onShowComments={showComments}
            />
          }
        />
      ) : null}
      {OpenLink && bridge ? (
        <OpenLink
          bridge={bridge}
          onOpen={(id) => actions.open(id)}
          onClose={() => setOpenLink(null)}
        />
      ) : null}
      {!titlebar && live.enabled ? (
        <div className="dk-share-floating">
          <ShareControl
            live={live}
            title={title}
            onShowComments={showComments}
          />
        </div>
      ) : null}
      <div className="dk-body">
        {showSidebar ? (
          <div className="dk-sidebar" data-overlay={narrow ? "" : undefined}>
            <LibrarySidebar
              currentPlace={view.kind === "place" ? view.place : null}
              header={
                playgroundId ? (
                  <PlaygroundRow
                    current={showingPlayground}
                    onOpen={openPlayground}
                  />
                ) : undefined
              }
              footer={<BackupsHealth chrome={chrome} />}
            />
          </div>
        ) : null}
        {/* A section, not <main>: the editor renders its own. */}
        <section
          className="dk-main"
          data-region=""
          aria-label="Document"
          data-view={view.kind}
        >
          <MainArea
            view={view}
            images={images}
            loadImages={loadImages}
            links={links}
            playgroundId={playgroundId}
            templateIds={templateIds}
            comments={comments}
            join={live}
            trashAtOpen={trashAtOpen}
          />
        </section>
      </div>
      <ShortcutSheetLoader target="desktop" />
      {view.kind === "doc" ? null : (
        // The editor shows notices itself; lists and empty states get the
        // same pill here (Undo after a move or a trash).
        <StatusPill placement="shell" />
      )}
      <ExportPill chrome={chrome} />
    </div>
  );
}

/** The Playground's sidebar row (UX §4.5), under Search. */
function PlaygroundRow({
  current,
  onOpen,
}: {
  current: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="lib-item"
      aria-current={current ? "page" : undefined}
      onClick={onOpen}
    >
      <FlaskConicalIcon aria-hidden="true" />
      <span className="lib-label">Playground</span>
    </button>
  );
}

function MainArea({
  view,
  images,
  loadImages,
  links,
  playgroundId,
  templateIds,
  comments,
  join,
  trashAtOpen,
}: {
  view: DesktopView;
  images?: ImageStoreHost;
  loadImages: (id: string) => Promise<boolean>;
  links: DesktopLinks | null | undefined;
  playgroundId: string | null;
  templateIds: ReadonlySet<string>;
  /** Its comments, once its lineage is known (`useDocComments`). */
  comments?: DocumentComments;
  /** The document's join, for the first-sync skeleton's banner (P4.5). */
  join?: JoinWait;
  trashAtOpen?: TrashAtOpen;
}): ReactNode {
  const { snapshot } = useLibrary();
  const docId = view.kind === "doc" ? view.id : null;
  // The Playground is never in the library's lists, nor in the Trash; a
  // template is listed apart. A document joined or made a moment ago isn't
  // listed yet: it waits on the skeleton, never called trashed (#446).
  // Before the lists load, storage's answer at open decides (#480).
  const listing = useDocListing(
    snapshot,
    docId,
    docId !== null && (docId === playgroundId || templateIds.has(docId)),
    trashAtOpen,
  );
  if (view.kind === "place") {
    return (
      <div
        className="dk-list"
        data-testid="desktop-place"
        data-title={placeTitle(view.place, snapshot)}
      >
        <LibraryList place={view.place} autoFocus={view.focus} />
      </div>
    );
  }
  // The editor mounts once the link host is known: a host arriving later
  // would rebuild its extensions. The chunk is local, so this is a frame.
  if (view.kind === "doc" && links === undefined) return null;
  if (view.kind === "doc") {
    // Trashed while open: still readable here, not editable (UX §5.3).
    const template = templateIds.has(view.id);
    const trashed = listing === "trashed";
    const entry = trashed ? trashedEntry(snapshot, view.id) : undefined;
    return (
      <>
        {trashed ? (
          <p className="dk-banner" role="status" dir="auto">
            {entry
              ? `“${entryTitle(entry)}” is in Trash. Restore it to keep editing.`
              : "This document is in Trash. Restore it to keep editing."}
          </p>
        ) : null}
        {view.imagesBlocked ? (
          <RemoteImagesBanner onLoad={() => loadImages(view.id)} />
        ) : null}
        {template ? (
          // The Template chip's words (§3.6, §5.2), as the notice for now.
          <p className="dk-banner" role="status" data-testid="template-banner">
            {
              "A template. Documents made from it don't change when you edit it."
            }
          </p>
        ) : null}
        {/* Binds the editor to its document for Restore This Version
            (`restore-version.ts`); `display: contents` keeps the layout. */}
        <div className="dk-doc" data-document-id={view.id}>
          <DocPageFrame docId={view.id}>
            {({ readOnly, outlineOverlay }) => (
              // A join shows the skeleton until its first sync (P4.5).
              <FirstSyncGate
                key={view.id}
                docId={view.id}
                join={join}
                unlisted={listing === "unlisted"}
              >
                <DocumentEditor
                  documentId={view.id}
                  readOnly={readOnly || trashed}
                  readOnlyReason={
                    trashed ? "trashed" : readOnly ? "reading" : null
                  }
                  outlineOverlay={outlineOverlay}
                  images={images}
                  linkHost={links?.host}
                  comments={comments}
                />
              </FirstSyncGate>
            )}
          </DocPageFrame>
        </div>
      </>
    );
  }
  return (
    <div className="dk-empty">
      <FileTextIcon aria-hidden="true" />
      <p dir="auto">Open a document from the sidebar.</p>
    </div>
  );
}
