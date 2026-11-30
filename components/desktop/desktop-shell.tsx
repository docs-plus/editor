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
import { PageFrame } from "@/components/prefs/page-frame";
import { ShortcutSheetLoader } from "@/components/shortcut-sheet/shortcut-sheet-loader";
import { StatusPill } from "@/components/smart-toolbar/status-pill";
import { announce } from "@/lib/announce";
import { FileTextIcon, FlaskConicalIcon } from "@/lib/icons";
import { isQuickOpenKey, type OpenTarget } from "@/lib/library/library-keys";
import { entryTitle } from "@/lib/library/tree-rows";
import type { DesktopFiles, ImportJob } from "@/lib/platform/desktop-files";
import type { DocHandle, DocSession } from "@/lib/platform/doc-session";
import { DocSessionProvider } from "@/lib/platform/doc-session-context";
import type { LibraryIndex } from "@/lib/platform/document-index";
import { subscribePrefs } from "@/lib/prefs/store-web";
import { cycleRegion, trackRegionFocus } from "@/lib/region-focus";
import { subscribeChoices } from "@/lib/remembered-choice";
import { isMac } from "@/lib/shortcuts";

import { DesktopTitlebar } from "./desktop-titlebar";
import type { ImportProblem } from "./file-actions";
import type { OpenOutcome } from "./restore-version";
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

export type DesktopView =
  | { kind: "doc"; id: string }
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
  /** The Playground and the first run (OB1); absent: neither. */
  onboarding?: DesktopOnboarding;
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

type FileModules = [
  typeof import("./file-actions"),
  typeof import("./file-dialogs"),
  typeof import("@/lib/import/convert-client"),
];

type FileDialog =
  | { kind: "problems"; problems: ImportProblem[]; total: number }
  | { kind: "snapshots"; docId: string; title: string }
  | null;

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
    onboarding,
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
    async (id: string): Promise<OpenOutcome> => {
      serial.current += 1;
      const mine = serial.current;
      // A document created a moment ago is written first (`index.create`
      // answers before storage has it).
      await written().catch(() => undefined);
      const result = await loadThrough(session, id);
      if (!result.ok) {
        // `already_open`: main brought the window that has it forward.
        if (result.code === "already_open") return "already_open";
        if (mine === serial.current) announce("Couldn't open that document.");
        return mine === serial.current ? "failed" : "superseded";
      }
      // The editor opens its own handle on the same session; this one
      // goes once it has (release waits a second before closing).
      requestAnimationFrame(() => result.handle.release());
      if (mine !== serial.current) return "superseded";
      writeLastDoc(id);
      shownDoc.current = id;
      showDocument?.(id);
      setView({ kind: "doc", id });
      return "opened";
    },
    [session, written, showDocument],
  );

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
      for (const id of new Set([initialDocId, readLastDoc()])) {
        if (settled()) return;
        if (id && (await openDocument(id)) === "opened") return;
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
      import("@/lib/import/convert-client"),
    ]).then((modules) => {
      setDialogs(modules[1]);
      return modules;
    });
    return fileModules.current;
  }, []);

  const runImport = useCallback(
    async (job: ImportJob, folderId: string | null) => {
      if (!files) return;
      acted.current = true;
      const [actions, , convert] = await loadFileModules();
      const converter = convert.createImportConverter();
      const outcome = await actions
        .runImportJob(files, job, folderId, converter)
        .finally(() => converter.dispose());
      if (outcome.problems.length > 0) {
        setFileDialog({
          kind: "problems",
          problems: outcome.problems,
          total: job.files.length,
        });
      } else {
        const message = actions.importedMessage(outcome);
        if (message) announce(message);
      }
      // One document (or the one you already had) opens in this window.
      const single =
        outcome.imported.length + outcome.existing.length === 1
          ? (outcome.imported[0]?.id ?? outcome.existing[0])
          : null;
      if (single) await openDocument(single);
    },
    [files, loadFileModules, openDocument],
  );

  const fileActions = useMemo<LibraryFileActions | null>(() => {
    if (!files) return null;
    return {
      importFiles: (folderId) => {
        void files
          .pickImport()
          .then((job) => (job ? runImport(job, folderId) : undefined))
          .catch(() => announce("Couldn't import those files."));
      },
      exportDocument: (id, format) => {
        void (async () => {
          const [actions] = await loadFileModules();
          const library = index.snapshot();
          const entry = library.items.find((doc) => doc.id === id);
          const title = entry ? entryTitle(entry) : "Untitled";
          const opened = await loadThrough(session, id);
          if (!opened.ok) {
            announce(
              opened.code === "already_open"
                ? `“${title}” is open in another window. Export it from there.`
                : "Couldn't export that document.",
            );
            return;
          }
          try {
            const tagNames = new Map(
              library.tags.map((tag) => [tag.id, tag.name]),
            );
            const request = actions.exportRequest(
              id,
              opened.handle.doc,
              format,
              {
                title,
                tags: (entry?.tagIds ?? [])
                  .map((tagId) => tagNames.get(tagId))
                  .filter((name): name is string => Boolean(name)),
                createdAt: entry?.createdAt ?? null,
                modifiedAt: entry?.modifiedAt ?? null,
              },
            );
            const saved = await files.exportFile(request);
            if (saved.saved) {
              announce(`Exported “${saved.name}”.`, {
                action: {
                  label: actions.revealLabel(),
                  run: () => void files.reveal({ token: saved.token }),
                },
              });
            }
          } catch {
            announce(`Couldn't export “${title}”.`);
          } finally {
            opened.handle.release();
          }
        })();
      },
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
        fileActions={fileActions}
      >
        <ShellLayout
          view={view}
          images={images}
          narrow={narrow}
          sidebarOpen={sidebarOpen}
          setSidebarOpen={setSidebarOpen}
          sidebarHidden={sidebarHidden}
          setSidebarHidden={setSidebarHidden}
          chrome={chrome}
          playgroundId={playgroundId}
          openPlayground={() => {
            acted.current = true;
            if (narrow) setSidebarOpen(false);
            void openPlayground();
          }}
          resetPlayground={askReset}
        />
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
        {onboardingUi && resetAsked ? (
          <onboardingUi.ResetPlaygroundDialog
            onReset={resetPlayground}
            onClose={() => setResetAsked(false)}
          />
        ) : null}
        {dialogs && files && fileDialog?.kind === "problems" ? (
          <dialogs.ImportProblemsDialog
            problems={fileDialog.problems}
            total={fileDialog.total}
            onClose={() => setFileDialog(null)}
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
      </LibraryProvider>
    </DocSessionProvider>
  );
}

/** The window's title: the document's, or the list's. */
function useViewTitle(view: DesktopView, playgroundId: string | null): string {
  const { snapshot } = useLibrary();
  if (view.kind === "place") return placeTitle(view.place, snapshot);
  if (view.kind === "doc" && view.id === playgroundId) return "Playground";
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
    newDocument(): void;
    resetPlayground(): void;
    quickOpen(): void;
    importFiles(): void;
    toggleSidebar(): void;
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
        toggleSidebar: () => latest.current.toggleSidebar(),
        resetPlayground: () => latest.current.resetPlayground(),
      }),
    );
  }, [chrome]);

  const { hasDoc, sidebarShown, canImport, playground } = shell;
  useEffect(() => {
    if (!chrome) return;
    let sent = "";
    const report = () => {
      const state = menuStateOf({
        hasDoc,
        sidebar: sidebarShown,
        canImport,
        playground,
      });
      const json = JSON.stringify(state);
      if (json === sent) return;
      sent = json;
      chrome.reportMenuState(state);
    };
    report();
    const offPrefs = subscribePrefs(report);
    const offChoices = subscribeChoices(report);
    // Reading mode is an attribute on <html> (`lib/prefs/reading-mode`).
    const observer = new MutationObserver(report);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-reading"],
    });
    return () => {
      offPrefs();
      offChoices();
      observer.disconnect();
    };
  }, [chrome, hasDoc, sidebarShown, canImport, playground]);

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
  narrow,
  sidebarOpen,
  setSidebarOpen,
  sidebarHidden,
  setSidebarHidden,
  chrome,
  playgroundId,
  openPlayground,
  resetPlayground,
}: {
  view: DesktopView;
  images?: ImageStoreHost;
  narrow: boolean;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  sidebarHidden: boolean;
  setSidebarHidden: (hidden: boolean) => void;
  chrome: WindowChrome | null;
  playgroundId: string | null;
  openPlayground: () => void;
  resetPlayground: () => void;
}) {
  const { actions, fileActions } = useLibrary();
  const showSidebar = narrow ? sidebarOpen : !sidebarHidden;
  const toggleSidebar = useCallback(() => {
    if (narrow) setSidebarOpen(!sidebarOpen);
    else setSidebarHidden(!sidebarHidden);
  }, [narrow, sidebarOpen, sidebarHidden, setSidebarOpen, setSidebarHidden]);
  const title = useViewTitle(view, playgroundId);
  const showingPlayground = view.kind === "doc" && view.id === playgroundId;
  const platform = chrome?.platform ?? null;

  useEffect(() => {
    if (platform) document.title = windowTitle(title, platform);
  }, [platform, title]);

  useNativeMenu(chrome, {
    hasDoc: view.kind === "doc",
    sidebarShown: showSidebar,
    canImport: fileActions?.importFiles !== undefined,
    playground: showingPlayground,
    newDocument: () => actions.createDocumentHere(),
    resetPlayground,
    quickOpen: () => actions.openQuickOpen(),
    // Into the folder on screen, else the library's top level (P2.8b).
    importFiles: () =>
      fileActions?.importFiles?.(
        view.kind === "place" && view.place.kind === "folder"
          ? view.place.id
          : null,
      ),
    toggleSidebar,
  });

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
  }, [actions, narrow, sidebarOpen, setSidebarOpen]);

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
        />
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
          <MainArea view={view} images={images} playgroundId={playgroundId} />
        </section>
      </div>
      <ShortcutSheetLoader target="desktop" />
      {view.kind === "doc" ? null : (
        // The editor shows notices itself; lists and empty states get the
        // same pill here (Undo after a move or a trash).
        <StatusPill placement="shell" />
      )}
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
  playgroundId,
}: {
  view: DesktopView;
  images?: ImageStoreHost;
  playgroundId: string | null;
}): ReactNode {
  const { snapshot } = useLibrary();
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
  if (view.kind === "doc") {
    // Trashed while open: still readable here, not editable (UX §5.3).
    // The Playground is never in the library's lists, nor in the Trash.
    const trashed =
      snapshot.ready &&
      view.id !== playgroundId &&
      !snapshot.items.some((doc) => doc.id === view.id);
    const entry = snapshot.trashed?.find((doc) => doc.id === view.id);
    return (
      <>
        {trashed ? (
          <p className="dk-banner" role="status" dir="auto">
            {entry
              ? `“${entryTitle(entry)}” is in Trash. Restore it to keep editing.`
              : "This document is in Trash. Restore it to keep editing."}
          </p>
        ) : null}
        {/* Binds the editor to its document for Restore This Version
            (`restore-version.ts`); `display: contents` keeps the layout. */}
        <div className="dk-doc" data-document-id={view.id}>
          <PageFrame>
            {({ readOnly, outlineOverlay }) => (
              <DocumentEditor
                key={view.id}
                documentId={view.id}
                readOnly={readOnly || trashed}
                outlineOverlay={outlineOverlay}
                images={images}
              />
            )}
          </PageFrame>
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
