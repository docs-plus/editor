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
 * Window tabs, Back and Forward come with the window chrome (P2.9a); until
 * then "open in a new tab" opens in this window.
 *
 * No Playground row yet: the desktop Playground is OB1's fixed teaching
 * document (onboarding design §1.3, UX §4.5), not the sandbox's generator,
 * whose remote images would break the offline rule.
 */
import "./desktop-shell.css";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { DocumentEditor } from "@/components/document-editor/document-editor";
import {
  type LibraryPlace,
  LibraryProvider,
  useLibrary,
} from "@/components/library/library-context";
import { LibraryList, placeTitle } from "@/components/library/library-list";
import { LibrarySidebar } from "@/components/library/library-sidebar";
import { PageFrame } from "@/components/prefs/page-frame";
import { StatusPill } from "@/components/smart-toolbar/status-pill";
import { announce } from "@/lib/announce";
import { FileTextIcon, PanelLeftIcon } from "@/lib/icons";
import { isQuickOpenKey, type OpenTarget } from "@/lib/library/library-keys";
import { entryTitle } from "@/lib/library/tree-rows";
import type { DocHandle, DocSession } from "@/lib/platform/doc-session";
import { DocSessionProvider } from "@/lib/platform/doc-session-context";
import type { LibraryIndex } from "@/lib/platform/document-index";
import { cycleRegion, trackRegionFocus } from "@/lib/region-focus";
import { isMac } from "@/lib/shortcuts";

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
  /**
   * The window now shows `id`, or a list when null (`app.showDocument`),
   * so a reload or a renderer crash reopens what it shows rather than the
   * window's first document.
   */
  showDocument?(id: string | null): void;
}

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
    showDocument,
  } = props;
  const narrow = useNarrow();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [view, setView] = useState<DesktopView>({ kind: "none" });
  /** The latest open wins: an older one that finishes later is dropped. */
  const serial = useRef(0);
  /** The person opened something: the first-place fallback stands down. */
  const acted = useRef(false);

  const openDocument = useCallback(
    async (id: string): Promise<boolean> => {
      serial.current += 1;
      const mine = serial.current;
      // A document created a moment ago is written first (`index.create`
      // answers before storage has it).
      await written().catch(() => undefined);
      const result = await loadThrough(session, id);
      if (!result.ok) {
        // `already_open`: main brought the window that has it forward.
        if (result.code !== "already_open" && mine === serial.current)
          announce("Couldn't open that document.");
        return false;
      }
      // The editor opens its own handle on the same session; this one
      // goes once it has (release waits a second before closing).
      requestAnimationFrame(() => result.handle.release());
      if (mine !== serial.current) return true;
      writeLastDoc(id);
      showDocument?.(id);
      setView({ kind: "doc", id });
      return true;
    },
    [session, written, showDocument],
  );

  // The first place: main's document, else the last one shown, else a
  // new document in an empty library, else Recent.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const settled = () => cancelled || acted.current;
      for (const id of new Set([initialDocId, readLastDoc()])) {
        if (settled()) return;
        if (id && (await openDocument(id))) return;
      }
      await loaded.catch(() => undefined);
      if (settled()) return;
      const library = index.snapshot();
      if (library.ready && library.items.length === 0) {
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
  }, [initialDocId, index, loaded, openDocument]);

  const onOpenDocument = useCallback(
    (id: string, target: OpenTarget) => {
      acted.current = true;
      if (target === "window") {
        openInNewWindow(id);
        return;
      }
      if (narrow) setSidebarOpen(false);
      void openDocument(id).then((opened) => {
        if (!opened) return;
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

  // A list (Recent, Trash…): main forgets the document, so a reload or a
  // crash doesn't bring back one the person has left.
  const showingList = view.kind === "place";
  useEffect(() => {
    if (showingList) showDocument?.(null);
  }, [showingList, showDocument]);

  const onOpenPlace = useCallback(
    (place: LibraryPlace, _target: OpenTarget) => {
      acted.current = true;
      serial.current += 1;
      // A list opened from the keyboard takes focus.
      const focus = document.activeElement?.matches(":focus-visible") ?? false;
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
      >
        <ShellLayout
          view={view}
          narrow={narrow}
          sidebarOpen={sidebarOpen}
          setSidebarOpen={setSidebarOpen}
        />
      </LibraryProvider>
    </DocSessionProvider>
  );
}

function ShellLayout({
  view,
  narrow,
  sidebarOpen,
  setSidebarOpen,
}: {
  view: DesktopView;
  narrow: boolean;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
}) {
  const { actions } = useLibrary();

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

  const showSidebar = !narrow || sidebarOpen;
  return (
    <div className="dk-shell" data-narrow={narrow ? "" : undefined}>
      {narrow ? (
        <div className="dk-topbar">
          <button
            type="button"
            className="dk-toggle"
            aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen(!sidebarOpen)}
          >
            <PanelLeftIcon aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <div className="dk-body">
        {showSidebar ? (
          <div className="dk-sidebar" data-overlay={narrow ? "" : undefined}>
            <LibrarySidebar
              currentPlace={view.kind === "place" ? view.place : null}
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
          <MainArea view={view} />
        </section>
      </div>
      {view.kind === "doc" ? null : (
        // The editor shows notices itself; lists and empty states get the
        // same pill here (Undo after a move or a trash).
        <StatusPill placement="shell" />
      )}
    </div>
  );
}

function MainArea({ view }: { view: DesktopView }): ReactNode {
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
    const trashed =
      snapshot.ready && !snapshot.items.some((doc) => doc.id === view.id);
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
        <PageFrame>
          {({ readOnly, outlineOverlay }) => (
            <DocumentEditor
              key={view.id}
              documentId={view.id}
              readOnly={readOnly || trashed}
              outlineOverlay={outlineOverlay}
            />
          )}
        </PageFrame>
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
