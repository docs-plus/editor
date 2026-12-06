"use client";

/**
 * The desktop renderer's composition root (architecture §2, §4). The only
 * module allowed to import `lib/platform/desktop/**` (architecture §3.3).
 *
 * - The packaged app (P2.5, P2.7): a `local-session` over `IpcDocStore`
 *   and the SQLite library (`RpcLibraryIndex` over `index.*`), both
 *   through the preload's `window.tinydocy`, shown by `DesktopShell`: the
 *   files sidebar, lists, Quick Open and the editor. The window's first
 *   document comes from `app.hello`. Quit and window close flush through
 *   `app.flushRequested`, never `beforeunload`; other windows' library
 *   changes arrive as `index.changed`.
 * - The dev bridge (NEXT_PUBLIC_DESKTOP_BRIDGE=dev, the `local` Playwright
 *   project): a loopback socket to `desktop/dev/storage-host.ts`, whose
 *   memory backend has documents but no library, so it opens one
 *   document (`?doc=`) without the sidebar (architecture §11).
 */
import { useEffect, useState } from "react";
import type { Doc as YDoc } from "yjs";

import { DocumentEditor } from "@/components/document-editor/document-editor";
import { PageFrame } from "@/components/prefs/page-frame";
// The page rules the first paint doesn't need; this root is a lazy chunk
// itself, so they load with it, before the editor renders.
import "@/components/prefs/page-text-styles";

import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { announce } from "@/lib/announce";
import { DOC_MIGRATIONS, DOC_SCHEMA } from "@/lib/doc-migrations";
import { createIpcDocWidthStore } from "@/lib/platform/desktop/ipc-doc-width";
import type { DocSession } from "@/lib/platform/doc-session";
import { DocSessionProvider } from "@/lib/platform/doc-session-context";
import { type DocStore, isDocStoreError } from "@/lib/platform/doc-store";
import { installDocWidthStore, refreshDocWidths } from "@/lib/prefs/doc-width";

import { installAppearanceSync } from "./appearance-sync";
import {
  DesktopShell,
  type DesktopShellProps,
  loadThrough,
} from "./desktop-shell";
import { withTrashAtOpen } from "./doc-listing";
import { installLinkRouter } from "./link-router";
import type { WindowChrome } from "./window-chrome";

/** The native chrome over the preload's bridge (P2.9a). */
export function bridgeChrome(bridge: TinydocyBridge): WindowChrome {
  return {
    platform: bridge.platform,
    onMenuIntent: (listener) =>
      bridge.on("app.menuIntent", ({ intent }) => listener(intent)),
    onFullScreen: (listener) =>
      bridge.on("app.windowState", ({ fullScreen }) => listener(fullScreen)),
    reportMenuState: (state) => {
      void bridge.invoke("app.menuState", state);
    },
    openSettings: (pane) => {
      void bridge.invoke("settings.open", pane ? { pane } : {});
    },
    onBackupHealth: (listener) => {
      let live = true;
      const off = bridge.on("app.backupHealthChanged", ({ health }) => {
        if (live) listener(health);
      });
      void bridge.invoke("app.backupHealth", {}).then((result) => {
        if (live && result.ok) listener(result.value);
      });
      return () => {
        live = false;
        off();
      };
    },
    onBackupsPill: (listener) => bridge.on("app.backupsPill", () => listener()),
    onExportProgress: (listener) => bridge.on("app.exportProgress", listener),
    onNotice: (listener) => {
      // Take what main kept now (the page may have started after the
      // nudge), and again on each nudge.
      const take = () => {
        void bridge.invoke("app.takeNotice", {}).then((result) => {
          if (result.ok && result.value)
            listener(result.value.message, result.value.done);
        });
      };
      take();
      return bridge.on("app.notice", take);
    },
    cancelExport: () => {
      void bridge.invoke("app.exportCancel", {});
    },
    showExport: () => {
      void bridge.invoke("app.showExport", {});
    },
    popupMenu: (x, y) => {
      void bridge.invoke("app.popupMenu", {
        x: Math.max(0, x),
        y: Math.max(0, y),
      });
    },
  };
}

type DevOpened = { session: DocSession; docId: string };

type DevBridgeConfig = { url: string; token: string };

declare global {
  interface Window {
    /** Set by the `local` Playwright project, one host per worker. */
    __TINYDOCY_DEV_BRIDGE?: DevBridgeConfig;
    /** Dev bridge only: saves every open document now (tests, reload). */
    __TINYDOCY_FLUSH?: () => Promise<void>;
    /** The packaged app's bridge, from the sandboxed preload (P2.5). */
    tinydocy?: TinydocyBridge;
  }
}

/** The dev bridge's document; `?doc=` overrides it. */
const DEFAULT_DOC_ID = "desktop-dev";

const RELEASE_RETRIES = 5;
const RELEASE_RETRY_MS = 100;

/**
 * Retries `load` on `already_open` for about half a second. A reload opens a
 * new connection, and its `load` can reach the dev storage host before the
 * old connection's close has released the document (two sockets, two
 * queues). Dev bridge only: in the shell, main's registry keeps a window's
 * hold across its own reload.
 */
export function retryWhileReleasing(
  store: DocStore,
  wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
): DocStore {
  return {
    append: (docId, record) => store.append(docId, record),
    compact: (docId, state, upToSeq) => store.compact(docId, state, upToSeq),
    close: (docId) => store.close(docId),
    flush: () => store.flush(),
    async load(docId) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await store.load(docId);
        } catch (error) {
          const releasing =
            isDocStoreError(error) && error.code === "already_open";
          if (!releasing || attempt >= RELEASE_RETRIES) throw error;
          await wait(RELEASE_RETRY_MS);
        }
      }
    },
  };
}

/**
 * The library's rename (G4): the title heading is the only title, so a
 * rename edits it through the session, on the window's open copy or on
 * one opened just for this (released at once; the session saves and
 * closes it a second later). A document another window holds is renamed
 * by that window ({@link renameAcrossWindows}). A join that hasn't synced
 * is refused (`awaiting_first_sync`): a title heading of its own would
 * land beside the shared one (P4.5, #440 review).
 */
export function renameThroughSession(
  session: DocSession,
  setTitle: (doc: YDoc, title: string) => void,
) {
  return async (id: string, title: string): Promise<void> => {
    const { handle, ok, code } = await loadThrough(session, id);
    if (!ok) throw Object.assign(new Error(`rename: ${code}`), { code });
    try {
      const state = handle.getState();
      if (state.readOnlyReason)
        throw Object.assign(new Error("rename: read only"), {
          code: "library_read_only",
        });
      if (!state.authoritative)
        throw Object.assign(new Error("rename: before the first sync"), {
          code: "awaiting_first_sync",
        });
      setTitle(handle.doc, title);
      await handle.flush();
    } finally {
      handle.release();
    }
  };
}

type Rename = (id: string, title: string) => Promise<void>;

const renameError = (code: string) =>
  Object.assign(new Error(`rename: ${code}`), { code });

/**
 * The library's rename in a window that may not hold the document: main
 * forwards it to the window that does (`doc.rename`), which applies it
 * through its own session and stays where it is; otherwise this window
 * renames it through its session. A holder slow to answer doesn't revert
 * the new title: the pill says it may take a moment.
 */
export function renameAcrossWindows(
  bridge: TinydocyBridge,
  renameHere: Rename,
): Rename {
  return async (id, title) => {
    const asked = await bridge.invoke("doc.rename", { docId: id, title });
    if (!asked.ok) throw renameError(asked.error.code);
    if (asked.value.late) announce("Rename may take a moment.");
    if (!asked.value.forwarded) await renameHere(id, title);
  };
}

/**
 * The holder's side of {@link renameAcrossWindows}: renames a document
 * this window holds when another window asks, and answers main with the
 * outcome (`doc.renamed`). Returns the unsubscribe.
 */
export function answerRenameRequests(
  bridge: TinydocyBridge,
  renameHere: Rename,
): () => void {
  return bridge.on("doc.renameRequested", async (request) => {
    let answer: { ok: boolean; code?: string };
    try {
      await renameHere(request.docId, request.title);
      answer = { ok: true };
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      answer = { ok: false, code: typeof code === "string" ? code : undefined };
    }
    // Main may be gone (quitting): the rename itself is already applied.
    await bridge
      .invoke("doc.renamed", { requestId: request.requestId, ...answer })
      .catch(() => undefined);
  });
}

/**
 * An update finished downloading (P3.3, UX §5.7): main tells the window in
 * front once per launch, and it shows the pill with [Restart Now]. Never
 * an automatic restart. Returns the unsubscribe.
 */
export function showUpdateReady(bridge: TinydocyBridge): () => void {
  return bridge.on("update.ready", ({ version }) => {
    announce(`TinyDocy ${version} is ready. It installs when you restart.`, {
      action: {
        label: "Restart Now",
        run: () => {
          void bridge.invoke("update.restart", {}).catch(() => undefined);
        },
      },
    });
  });
}

/** Queue events after which this window's queue won't run again. */
const QUEUE_ENDED = new Set(["halted", "refused"]);

/**
 * Starts the derive queue's Web Worker (offline revision §4.3, LK4a): it
 * derives Linked from, headings, title and snippet for documents no editor
 * has open. Every window starts one; main hands documents to one window at
 * a time. It throttles while any app window has focus (`app.focusChanged`),
 * looks again on `index.changed` and on focus (the window that ran the
 * queue may have closed), and stops with the page. A queue that halts, is
 * refused or whose worker fails releases the queue (`derive.release`), so
 * another window takes it at once, and so does a quit or a window close
 * (`app.flushRequested`). Returns the stop.
 */
export function startDeriveQueue(
  bridge: TinydocyBridge,
  appFocused: boolean,
): () => void {
  let stopped = false;
  let teardown = () => {};
  // Ends the storage calls' retries too (`derive-rpc.ts`).
  const abort = new AbortController();
  const stop = () => {
    stopped = true;
    abort.abort();
    teardown();
    teardown = () => {};
  };
  // Another window may take the queue at once (`derive.release`).
  const release = () => {
    void bridge.invoke("derive.release", {}).catch(() => undefined);
  };
  void Promise.all([
    import("@/lib/links/derive-worker-host"),
    import("@/lib/platform/desktop/derive-rpc"),
  ])
    .then(([host, rpc]) => {
      if (stopped) return;
      const storage = rpc.createIpcDeriveStorage(bridge, {
        signal: abort.signal,
      });
      const queue = host.startDeriveWorker(storage, {
        focused: appFocused,
        onEvent: (event) => {
          if (event.type === "failed" || QUEUE_ENDED.has(event.type))
            console.warn(`[derive] ${event.type}`, event);
          const dead =
            QUEUE_ENDED.has(event.type) ||
            (event.type === "error" && event.code === "worker_error");
          if (dead) {
            stop();
            release();
          }
        },
      });
      const wake = () => queue.wake();
      const offChanged = bridge.on("index.changed", wake);
      const offFocus = bridge.on("app.focusChanged", ({ focused }) =>
        queue.setFocused(focused),
      );
      // A quit or a window close: the page is going, and no 8 MiB load
      // may sit ahead of the flush's saves on the storage thread.
      const offFlush = bridge.on("app.flushRequested", () => {
        stop();
        release();
      });
      window.addEventListener("focus", wake);
      teardown = () => {
        offChanged();
        offFocus();
        offFlush();
        window.removeEventListener("focus", wake);
        queue.stop();
      };
    })
    .catch((error: unknown) => {
      // Linked from waits for the next launch; the library works without it.
      console.warn("[derive] the queue did not start", error);
      release();
    });
  // A stable handler: it always runs the current teardown.
  window.addEventListener("pagehide", stop, { once: true });
  return () => {
    window.removeEventListener("pagehide", stop);
    stop();
  };
}

/**
 * A library change storage refused after every retry (`RpcLibraryIndex`
 * retries retryable refusals such as `rate_limited` first). The change is
 * undone in the sidebar (the index reloads), so the person is told; the
 * code goes to the console only, never into the pill.
 */
export function reportLibraryError(error: unknown, op: string): void {
  const code = (error as { code?: unknown } | null)?.code;
  console.warn(`[library] ${op} refused: ${String(code ?? error)}`);
  announce(
    op === "reload"
      ? "Couldn't update the library. It may be out of date for a moment."
      : code === "awaiting_first_sync"
        ? "This live document hasn't arrived yet. Rename it once it opens."
        : "Couldn't save that change to your library. Try again in a moment.",
  );
}

/**
 * Main's flush request (quit or window close; 3 s at most). The document
 * saves start at once, never behind the library: its retry backoff ends
 * (`stopRetries`) and its last writes settle alongside the saves.
 */
export async function flushForQuit(
  index: { stopRetries(): void; written(): Promise<void> },
  session: { flush(): Promise<void> },
): Promise<void> {
  index.stopRetries();
  await Promise.all([session.flush(), index.written().catch(() => undefined)]);
}

function devBridgeConfig(): DevBridgeConfig | null {
  if (window.__TINYDOCY_DEV_BRIDGE) return window.__TINYDOCY_DEV_BRIDGE;
  const url = process.env.NEXT_PUBLIC_DESKTOP_BRIDGE_URL;
  const token = process.env.NEXT_PUBLIC_DESKTOP_BRIDGE_TOKEN;
  return url && token ? { url, token } : null;
}

/** Everything the packaged window needs, once the bridge said hello. */
type Packaged = DesktopShellProps & { flush(): Promise<void> };

async function startPackaged(
  bridge: TinydocyBridge,
  onClose: (close: () => void) => void,
): Promise<Packaged> {
  const [
    ipc,
    local,
    rpc,
    ipcLibrary,
    title,
    ipcFiles,
    ipcBlobs,
    refs,
    desktopImages,
    liveAssetsModule,
    ipcVersions,
  ] = await Promise.all([
    import("@/lib/platform/desktop/ipc-doc-store"),
    import("@/lib/platform/local-session"),
    import("@/lib/platform/desktop/library-index-rpc"),
    import("@/lib/platform/desktop/ipc-library-index"),
    import("@/lib/platform/doc-title"),
    import("@/lib/platform/desktop/ipc-files"),
    import("@/lib/platform/desktop/ipc-blob-store"),
    import("@/lib/assets/asset-recount"),
    import("./desktop-images"),
    import("@/lib/assets/live-assets"),
    import("@/lib/platform/desktop/ipc-versions"),
  ]);
  const hello = await bridge.invoke("app.hello", { build: bridge.build });
  if (!hello.ok) throw new Error(hello.error.code);
  // The Playground's row and the first run (OB1). Without an answer the
  // window opens as before: no Playground, no welcome sheet.
  const started = await bridge.invoke("onboarding.state", {}).catch(() => null);
  const onboardingState = started?.ok
    ? started.value
    : { firstRun: false, playgroundId: null, whatsNew: null };
  // Images this window stores stay current until a stored state names them.
  // A live document's missing images are fetched by main first (P4.4d).
  const ipcStore = ipcBlobs.createIpcBlobStore(bridge);
  const liveAssets = liveAssetsModule.createLiveAssets({
    fetch: async (docId, hexes) => {
      const result = await bridge.invoke("share.fetchAssets", {
        docId,
        hexes,
      });
      if (result.ok) return result.value;
      return result.error.code === "rate_limited" ? "rate_limited" : null;
    },
    warm: (hexes) => ipcStore.has(hexes),
    clock: {
      now: () => Date.now(),
      setTimer: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    },
  });
  const blobs = refs.withPendingRefs(
    liveAssetsModule.withLiveAssets(ipcStore, liveAssets),
  );
  // Trashed at launch: read-only before the library's lists load (#480).
  const { store, trashAtOpen } = withTrashAtOpen(ipc.createIpcDocStore(bridge));
  const session = local.createLocalSession({
    store,
    // The schema this build writes and its forward steps (C8: 1 = chips),
    // so a document this build stamped is never `doc_too_new` here.
    schema: DOC_SCHEMA,
    migrations: DOC_MIGRATIONS,
    describe: title.describeDoc,
    // References follow each stored state, at open and compaction (§3.4).
    onStoredState: refs.recountStoredStates(blobs),
    // A joined document syncs before it may be seeded (P4.5).
    awaitsFirstSync: async (docId) => {
      const state = await bridge.invoke("share.state", { docId });
      return state.ok && state.value?.status === "joining";
    },
  });
  const renameHere = renameThroughSession(session, title.setTitleText);
  const offRename = answerRenameRequests(bridge, renameHere);
  const offUpdateReady = showUpdateReady(bridge);
  const index = new rpc.RpcLibraryIndex({
    call: ipcLibrary.createIpcLibraryCall(bridge),
    renameTitle: renameAcrossWindows(bridge, renameHere),
    onError: reportLibraryError,
  });
  const offChanged = ipcLibrary.onIndexChanged(
    bridge,
    (rev, changes, fromRev) => index.indexChanged(rev, changes, fromRev),
  );
  // Main asks before a quit or a window close; the preload answers once
  // this settles (3 s at most). Library writes queue on the same flush.
  const offFlush = bridge.on("app.flushRequested", () =>
    flushForQuit(index, session),
  );
  const stopDerive = startDeriveQueue(bridge, hello.value.appFocused);
  onClose(() => {
    offChanged();
    offFlush();
    offRename();
    offUpdateReady();
    stopDerive();
    index.destroy();
  });
  return {
    session,
    index,
    initialDocId: hello.value.docId,
    written: () => index.written(),
    loaded: index.load(),
    openInNewWindow: (id) => {
      void bridge.invoke("app.openWindow", { docId: id });
    },
    chrome: bridgeChrome(bridge),
    bridge,
    files: ipcFiles.createIpcFiles(bridge),
    showDocument: (id) => {
      void bridge
        .invoke("app.showDocument", { docId: id })
        .catch(() => undefined);
    },
    images: desktopImages.createDesktopImages(
      blobs,
      desktopImages.createDesktopRemoteImages(bridge.invoke.bind(bridge)),
    ),
    backlinks: index,
    versions: ipcVersions.createIpcVersions(bridge),
    docHeadings: (id) => index.docHeadings(id),
    linkPeek: (id, tocId) => index.linkPeek(id, tocId),
    onboarding: {
      ...onboardingState,
      done: () => {
        void bridge.invoke("onboarding.done", {}).catch(() => undefined);
      },
      whatsNewShown: () => {
        void bridge
          .invoke("onboarding.whatsNewShown", {})
          .catch(() => undefined);
      },
      openWhatsNew: () => {
        void bridge
          .invoke("onboarding.openWhatsNew", {})
          .catch(() => undefined);
      },
      openStorageSettings: () => {
        void bridge
          .invoke("settings.open", { pane: "storage" })
          .catch(() => undefined);
      },
    },
    liveAssets,
    trashAtOpen,
    flush: () => session.flush(),
  };
}

export function DesktopRoot() {
  const [packaged, setPackaged] = useState<Packaged | null>(null);
  const [devOpened, setDevOpened] = useState<DevOpened | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let close = () => {};

    if (process.env.NEXT_PUBLIC_DESKTOP_BRIDGE === "dev") {
      const config = devBridgeConfig();
      if (!config) {
        setProblem("No storage host. Start bun desktop/dev/storage-host.ts.");
        return;
      }
      const docId =
        new URLSearchParams(window.location.search).get("doc") ??
        DEFAULT_DOC_ID;
      // The import()s sit inside the literal branch, so a release build
      // (flag inlined as "") has no bridge chunk; the export checks it.
      Promise.all([
        import("@/lib/platform/desktop/dev-bridge"),
        import("@/lib/platform/desktop/rpc-doc-store"),
        import("@/lib/platform/local-session"),
      ])
        .then(async ([bridgeModule, rpc, local]) => {
          const bridge = bridgeModule.connectDevBridge(config);
          close = () => bridge.close();
          await bridge.call("create", { docId });
          const session = local.createLocalSession({
            store: retryWhileReleasing(rpc.createRpcDocStore(bridge.call)),
            schema: DOC_SCHEMA,
            migrations: DOC_MIGRATIONS,
          });
          return { session, docId };
        })
        .then(
          (result) => {
            if (cancelled) return close();
            window.__TINYDOCY_FLUSH = () => result.session.flush();
            setDevOpened(result);
          },
          (error: unknown) => {
            if (!cancelled) setProblem(`Library unavailable: ${String(error)}`);
          },
        );
    } else if (window.tinydocy) {
      const bridge = window.tinydocy;
      // Links leave through the bridge, never window.open (N2).
      const unroute = installLinkRouter(bridge);
      // Appearance is main's (Settings › General); this page follows it.
      const unsync = installAppearanceSync(bridge);
      // A document's own page width lives in `doc_view` (preferences §5.8).
      const uninstallWidths = installDocWidthStore(
        createIpcDocWidthStore(bridge),
      );
      // Settings › Page "Reset them" (or its Undo) changed them all.
      const offWidths = bridge.on("view.widthsChanged", refreshDocWidths);
      const unwidths = () => {
        offWidths();
        uninstallWidths();
      };
      let stop = () => {};
      close = () => {
        stop();
        unroute();
        unsync();
        unwidths();
      };
      startPackaged(bridge, (off) => {
        stop = off;
      }).then(
        (result) => {
          if (cancelled) return close();
          setPackaged(result);
        },
        (error: unknown) => {
          if (!cancelled) setProblem(`Library unavailable: ${String(error)}`);
        },
      );
    } else {
      setProblem("Library unavailable.");
    }

    return () => {
      cancelled = true;
      delete window.__TINYDOCY_FLUSH;
      close();
    };
  }, []);

  // Save on hide and blur, as the desktop shell does (architecture §5.2).
  const flush = packaged?.flush ?? devOpened?.session.flush;
  useEffect(() => {
    if (!flush) return;
    const save = () => void flush().catch(() => undefined);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") save();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", save);
    window.addEventListener("pagehide", save);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", save);
      window.removeEventListener("pagehide", save);
    };
  }, [flush]);

  if (problem) {
    return (
      <p role="alert" className="p-4 text-sm">
        {problem}
      </p>
    );
  }
  if (packaged) {
    const { flush: _flush, ...shell } = packaged;
    return <DesktopShell {...shell} />;
  }
  if (!devOpened) return null;
  return (
    <DocSessionProvider value={devOpened.session}>
      <PageFrame>
        {({ readOnly, outlineOverlay }) => (
          <DocumentEditor
            documentId={devOpened.docId}
            readOnly={readOnly}
            readOnlyReason={readOnly ? "reading" : null}
            outlineOverlay={outlineOverlay}
          />
        )}
      </PageFrame>
    </DocSessionProvider>
  );
}
