"use client";

/**
 * The web library's composition root (web library §7.3, W4), as
 * `DesktopRoot` is desktop's: it creates the library connection,
 * `IdbDocStore`, the writer-lease session (W3) and `BrowserShell` inside
 * the component, provides the `DocSession`, and prefetches the editor
 * chunk at mount. It never imports `collab-session`, the sandbox's tab
 * list, its connection state, the offline cache or analytics (the
 * import-boundary test), so the page opens no socket.
 *
 * The open document lives in `history.state.doc`, never in the URL
 * (§5.3): reload, Back and Forward work, and a copied address is only the
 * library home.
 *
 * W4 shows a basic list of documents; W5 replaces it with the shared
 * `components/library` sidebar on `IdbDocumentIndex`.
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
import { LeaseBanner } from "@/components/library/lease-banner";
import { PageFrame } from "@/components/prefs/page-frame";
import { Button } from "@/components/ui/button";
import { FilePlusIcon } from "@/lib/icons";
import { SANDBOX_HREF } from "@/lib/library/surface";
import type { DocHandle } from "@/lib/platform/doc-session";
import { DocSessionProvider } from "@/lib/platform/doc-session-context";
import type { DocStore } from "@/lib/platform/doc-store";
import { describeDoc, setTitleText } from "@/lib/platform/doc-title";
import { BrowserShell } from "@/lib/platform/web/library/browser-shell";
import { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import {
  type LibraryDb,
  type LibraryEvent,
  openLibraryDb,
} from "@/lib/platform/web/library/library-db";
import {
  createLibraryDoc,
  type LibraryDocSummary,
  listLibraryDocs,
} from "@/lib/platform/web/library/library-docs";
import {
  createWebDocSession,
  type WebDocSession,
} from "@/lib/platform/web/library/web-doc-session";

import { LibraryProblem, type ProblemKind } from "./library-problem";

const DocumentEditor = dynamic(
  () =>
    import("@/components/document-editor/document-editor").then(
      (module) => module.DocumentEditor,
    ),
  { ssr: false, loading: () => <SkeletonDocument /> },
);

/** A document id as `crypto.randomUUID()` makes them (§5.3). */
const DOC_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The document in `history.state`, or null; anything malformed is `"invalid"`. */
function docFromHistory(): string | null | "invalid" {
  const state = history.state as { doc?: unknown } | null;
  if (!state || state.doc === undefined) return null;
  return typeof state.doc === "string" && DOC_ID.test(state.doc)
    ? state.doc
    : "invalid";
}

type Library = {
  db: LibraryDb;
  session: WebDocSession;
};

/** Opens storage and the session; closes everything on unmount. */
function useLibraryConnection(
  onSaved: (id: string, title: string | undefined) => void,
) {
  const [library, setLibrary] = useState<Library | null>(null);
  const [problem, setProblem] = useState<ProblemKind | null>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let close = () => {};
    const onEvent = (event: LibraryEvent) => {
      if (cancelled) return;
      if (event === "library_upgrade_blocked") setBlocked(true);
      else if (event === "library_upgrade_unblocked") setBlocked(false);
      else if (event === "library_reload") setProblem("library_reload");
      else if (event === "library_too_new") setProblem("library_too_new");
    };
    openLibraryDb({ onEvent }).then(
      (db) => {
        if (cancelled) {
          db.close();
          return;
        }
        const idb = new IdbDocStore({ library: db });
        const store: DocStore = {
          load: (id) => idb.load(id),
          // The list cares only about titles; the root compares them, so
          // ordinary typing never re-renders it.
          append: (id, record) =>
            idb.append(id, record).then((seq) => {
              onSaved(id, record.title);
              return seq;
            }),
          compact: (id, state, upTo) => idb.compact(id, state, upTo),
          close: (id) => idb.close(id),
          flush: () => idb.flush(),
        };
        const session = createWebDocSession({
          store,
          describe: describeDoc,
          setTitle: setTitleText,
        });
        // Batches still queued are written before another tab's upgrade
        // closes this connection (§2.2 As built).
        const unhook = db.addCloseHook(() => session.flush());
        const shell = new BrowserShell({
          flush: () => session.flush(),
          hasUnsaved: () => session.hasUnsaved(),
        });
        close = () => {
          shell.dispose();
          unhook();
          void session.dispose().finally(() => {
            void idb.dispose();
            db.close();
          });
        };
        setLibrary({ db, session });
      },
      () => {
        if (!cancelled) setProblem("library_unavailable");
      },
    );
    return () => {
      cancelled = true;
      close();
    };
  }, [onSaved]);

  return { library, problem, blocked };
}

export function LibraryRoot() {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const [docs, setDocs] = useState<LibraryDocSummary[] | null>(null);
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const onSaved = useCallback(
    (id: string, title: string | undefined) => {
      if (title === undefined) return;
      const listed = docsRef.current?.find((doc) => doc.id === id);
      if (!listed || listed.title !== title) refresh();
    },
    [refresh],
  );
  const { library, problem, blocked } = useLibraryConnection(onSaved);
  const [current, setCurrent] = useState<string | null | "invalid">(null);

  // The editor chunk starts loading at once, as the sandbox does.
  useEffect(() => {
    void import("@/components/document-editor/document-editor");
  }, []);

  useEffect(() => {
    setCurrent(docFromHistory());
    const onPop = () => setCurrent(docFromHistory());
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("popstate", onPop);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("popstate", onPop);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    if (!library) return;
    let cancelled = false;
    // `revision` asks for a fresh list after a save or a return to the tab.
    void revision;
    listLibraryDocs(library.db).then(
      (rows) => {
        if (!cancelled) setDocs(rows);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [library, revision]);

  const open = useCallback((id: string) => {
    // No URL argument: the App Router then treats it as state, not a
    // navigation, and keeps `doc` beside its own keys.
    history.pushState({ ...history.state, doc: id }, "");
    setCurrent(id);
  }, []);

  const goHome = useCallback(() => {
    history.pushState({ ...history.state, doc: undefined }, "");
    setCurrent(null);
  }, []);

  const create = useCallback(async () => {
    if (!library) return;
    const { id } = await createLibraryDoc(library.db);
    // Listed at once, so the open never flashes "not in this browser".
    setDocs((current) => [
      { id, title: "", modifiedAt: Date.now() },
      ...(current ?? []),
    ]);
    refresh();
    open(id);
  }, [library, open, refresh]);

  if (problem === "library_unavailable") {
    return <LibraryProblem kind="library_unavailable" />;
  }

  const known =
    typeof current === "string" &&
    current !== "invalid" &&
    (docs === null || docs.some((doc) => doc.id === current));
  const missing = current === "invalid" || (current !== null && !known);

  return (
    <div className="lw-shell">
      <nav className="lw-sidebar" aria-label="My documents">
        <div className="lw-sidebar-head">
          <p className="lw-heading">My documents</p>
          <p className="lw-muted">Stored in this browser</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="lw-new"
          onClick={() => void create()}
          disabled={!library || problem === "library_too_new"}
        >
          <FilePlusIcon aria-hidden="true" />
          New document
        </Button>
        <DocList docs={docs} current={current} onOpen={open} />
      </nav>
      <main className="lw-main">
        {blocked ? <LibraryProblem kind="library_upgrade_blocked" /> : null}
        {problem === "library_reload" || problem === "library_too_new" ? (
          <LibraryProblem kind={problem} />
        ) : null}
        <MainArea
          library={library}
          docs={docs}
          current={known ? (current as string) : null}
          missing={missing}
          readOnly={problem !== null}
          onCreate={() => void create()}
          onHome={goHome}
        />
      </main>
    </div>
  );
}

function DocList({
  docs,
  current,
  onOpen,
}: {
  docs: LibraryDocSummary[] | null;
  current: string | null;
  onOpen: (id: string) => void;
}) {
  if (!docs || docs.length === 0) return null;
  return (
    <ul className="lw-list">
      {docs.map((doc) => (
        <li key={doc.id}>
          <button
            type="button"
            className="lw-item"
            aria-current={doc.id === current ? "page" : undefined}
            onClick={() => onOpen(doc.id)}
            dir="auto"
          >
            {doc.title.trim() || "Untitled"}
          </button>
        </li>
      ))}
    </ul>
  );
}

function MainArea({
  library,
  docs,
  current,
  missing,
  readOnly,
  onCreate,
  onHome,
}: {
  library: Library | null;
  docs: LibraryDocSummary[] | null;
  current: string | null;
  missing: boolean;
  readOnly: boolean;
  onCreate: () => void;
  onHome: () => void;
}): ReactNode {
  if (missing && docs !== null) {
    return <LibraryProblem kind="not_in_browser" onAction={onHome} />;
  }
  if (!library || docs === null) return null;
  if (current) {
    return (
      <OpenDocument
        key={current}
        session={library.session}
        docId={current}
        readOnly={readOnly}
      />
    );
  }
  if (docs.length === 0) return <FirstRun onCreate={onCreate} />;
  return (
    <div className="lw-empty">
      <p dir="auto">Open a document from the list, or start a new one.</p>
    </div>
  );
}

function FirstRun({ onCreate }: { onCreate: () => void }) {
  return (
    <section className="lw-first-run" aria-labelledby="lw-first-run-title">
      <h1 id="lw-first-run-title">My documents</h1>
      <p>
        Documents you create here are saved in this browser on this device. They
        aren’t shared and aren’t sent to our server.
      </p>
      <p className="lw-muted">
        Had documents here before? Your browser may have removed them.
      </p>
      <div className="lw-actions">
        <Button onClick={onCreate}>New document</Button>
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
 * One open document: the lease banner above the editor. Holds its own
 * handle, so the lease is known before the editor chunk arrives.
 */
const OpenDocument = memo(function OpenDocument({
  session,
  docId,
  readOnly,
}: {
  session: WebDocSession;
  docId: string;
  readOnly: boolean;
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
        <LeaseBanner lease={lease} onEditingHere={focusEditor} />
      </div>
      <div className="lw-doc" data-document-id={docId}>
        <PageFrame>
          {({ readOnly: reading, outlineOverlay }) => (
            <DocumentEditor
              documentId={docId}
              readOnly={reading || readOnly}
              outlineOverlay={outlineOverlay}
            />
          )}
        </PageFrame>
      </div>
    </DocSessionProvider>
  );
});
