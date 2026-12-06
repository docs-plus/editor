/**
 * `doc-handlers` (desktop architecture §2, §7, §8.1): the Electron-free core
 * of main's IPC. Each handler takes the calling window and the raw request,
 * runs the channel's guard, checks the open-document registry, and forwards
 * to the storage worker with the window as `owner`. It answers with an
 * `IpcResult`; nothing is thrown across.
 *
 * The sender check (top frame, app origin, a window main created) happens
 * before this, in the adapter (`ipc.ts`), because it needs Electron. The dev
 * storage host (P2.4b) runs this same core over a WebSocket.
 */

import { DEFAULT_SHARE_HOST } from "../shared/app-identity";
import type { IpcResult } from "../shared/errors";
import { type ErrorCode, fail, isErrorCode, ok } from "../shared/errors";
import {
  type AboutInfo,
  type BackupHealth,
  type BackupStatus,
  type CallArgs,
  type CallChannel,
  type CallResult,
  calls,
  IPC_BUILD,
  LIBRARY_OPS,
  type LibraryChannel,
} from "../shared/ipc-contract";
import {
  LIBRARY_BUDGET_TIME_MS,
  LIBRARY_BUDGET_UNITS,
  LIBRARY_BUDGET_WINDOW_MS,
  LIBRARY_CALL_TIMEOUT_MS,
  LIBRARY_MAX_PENDING,
} from "../shared/limits";
import type {
  DesktopPrefs,
  PrefsPatch,
  SettingsPane,
} from "../shared/prefs-contract";
import type { UpdateStatus } from "../shared/update-contract";
import type { DocWidthRow } from "../storage/engine/doc-view";

/**
 * The widths Settings' last "Reset them" removed, for its Undo, and the
 * window that reset them: only that window's Undo restores them, and they
 * are dropped when that window reloads or closes (a library switch
 * reloads every window), so an Undo never reaches a different library.
 */
type WidthReset = { current: { windowId: number; rows: DocWidthRow[] } | null };

import type { CallMeter, StorageOp, StorageOps } from "../storage/protocol";
import { createDeriveHandlers, type DeriveHandlers } from "./derive-handlers";
import type { SafeFields } from "./diagnostics";
import type { FileOps } from "./file-ops";
import { createIdentityHandlers } from "./identity-handlers";
import { parseJoinText } from "./join-link";
import type { OpenDocRegistry } from "./registry";
import { isFetchableUrl } from "./remote-image-net";
import type { RemoteImageGrants } from "./remote-image-route";
import {
  createRenameForwarding,
  type RenameAnswer,
  type RenameRequest,
} from "./rename-forwarding";
import {
  type ConsentBroker,
  PROMPTED_LIBRARY_CHANNELS,
  type ShareHandlers,
} from "./share-handlers";
import {
  bundledNotesVersions,
  parseVersion,
  whatsNewDecision,
} from "./whats-new-pill";
import { REFUSED, TIMED_OUT, WindowWork, type WorkMeter } from "./window-work";

/**
 * One storage request. `meter`, when given, receives the worker's own time
 * on it (`StorageClient` fills it in; tests and the dev host may not).
 */
export type StorageCall = <K extends StorageOp>(
  op: K,
  args: StorageOps[K]["args"],
  meter?: CallMeter,
) => Promise<StorageOps[K]["result"]>;

export type DocHandlerDeps = {
  registry: OpenDocRegistry;
  /**
   * Single remote images each window loaded (`remoteImages.allowOne`),
   * which the `/_remote/` route reads. Absent (the dev storage host): the
   * call is accepted and nothing serves the image.
   */
  remoteImages?: RemoteImageGrants;
  call: StorageCall;
  /** Brings a window forward (a document it holds was opened elsewhere). */
  focusWindow: (windowId: number) => void;
  /** The document main opened this window for, if any. */
  windowDoc: (windowId: number) => string | null;
  /** The build this main was made from (tests pass their own). */
  build?: string;
  /**
   * Opens a link in the system browser (`shell.openLink`); true if it did.
   * Passing `fromTopAppFrame: true` is safe only because `ipc.ts`'s sender
   * check lets nothing but the app's top frame reach these handlers.
   */
  openLink?: (windowId: number, url: string) => boolean;
  /** Answers `app.flushed` (the quit coordinator). */
  onFlushed?: (windowId: number, requestId: number) => void;
  /**
   * Opens `docId` in its own window (`app.openWindow`): focuses the window
   * that holds it, else creates one. False when it opened nothing (the
   * document is gone, or the window asked too often).
   */
  openWindow?: (windowId: number, docId: string) => Promise<boolean>;
  /** The window's state the native menu mirrors (`app.menuState`, P2.9a). */
  onMenuState?: (windowId: number, state: CallArgs<"app.menuState">) => void;
  /** Pops the application menu at a point in the window (`app.popupMenu`). */
  popupMenu?: (windowId: number, x: number, y: number) => void;
  /**
   * Tells every document window that Settings reset (or put back) the
   * documents' own widths (`view.widthsChanged`). Absent: nobody is told.
   */
  docWidthsChanged?: () => void;
  /**
   * Import, export, daily copies and Show in Finder (P2.8b). Absent in
   * the dev storage host, which refuses those channels (`forbidden`).
   */
  files?: FileOps;
  /** The window now shows `docId` (main reopens it after a reload). */
  showDocument?: (windowId: number, docId: string | null) => void;
  /** Sends `doc.renameRequested` to the holder; false if it is gone. */
  sendRenameRequest?: (windowId: number, request: RenameRequest) => boolean;
  /** Main's diagnostics ring (refusals, a window out of its library budget). */
  log?: (event: string, fields?: SafeFields) => void;
  /** Whether any app window has focus (`app.hello`, then `app.focusChanged`). */
  appFocused?: () => boolean;
  /** The clock of the library budget (tests pass their own). */
  now?: () => number;
  /** A pill main kept for a window (`app.takeNotice`), taken once. */
  takeNotice?: (windowId: number) => { message: string; done: boolean } | null;
  /** File › Export All… from a document window: Cancel and Show in Finder. */
  windowExport?: {
    cancel: (windowId: number) => void;
    show: (windowId: number) => Promise<boolean>;
  };
  /** Show in Finder for a document's readable backup (UX §5.6). */
  revealBackup?: (
    windowId: number,
    docId: string,
  ) => Promise<"shown" | "no_file" | "failed" | "gone">;
  /** The backups' app health (`app.backupHealth`); absent: always fine. */
  backupHealth?: () => Promise<BackupHealth | null>;
  /** A document's content is being written (the backup folder's next pass looks). */
  onContentWrite?: () => void;
  /** Settings, backups and About (P2.9b). Absent: those calls fail. */
  settings?: SettingsDeps;
  /**
   * Runs before a library call is queued (P4.4c's Trash prompts): answers
   * with a refusal to stop it, or null to go on. Outside the window's
   * budget queue, because it may wait on the person.
   */
  beforeLibrary?: (
    windowId: number,
    channel: LibraryChannel,
    args: unknown,
  ) => Promise<IpcResult<never> | null>;
  /**
   * Test builds (`test-hooks.ts` `libraryDown`): while it answers true,
   * library calls are refused as `library_unavailable`. Absent elsewhere.
   */
  libraryDown?: () => boolean;
  /** The share host links point at (`tiny.docs.plus`); tests pass their own. */
  shareHost?: string;
  /** Sharing (P4.4a). Absent: every `share.*` call is `shares_off`. */
  sharing?: { handlers: ShareHandlers; consent: ConsentBroker };
  /** Tests (`TINYDOCY_ONBOARDING=off`): no Playground, no welcome sheet. */
  onboardingOff?: boolean;
  /** `app.getVersion()`, for the What's New pill (OB3). */
  appVersion?: () => string;
  /** Versions with bundled notes (OB3); default: what the build lists. */
  notesVersions?: () => readonly string[];
  /** Test builds: the one `host:port` remote images may come from anyway. */
  exemptAuthority?: string;
  /** The update feed (P3.3). Absent (the dev storage host): `forbidden`. */
  updates?: UpdateDeps;
};

/** What the update calls reach in main (P3.3, `updater/`). */
export type UpdateDeps = {
  status: () => UpdateStatus;
  /** Starts a check (or a download) and answers at once. */
  check: () => void;
  download: () => void;
  restart: () => boolean;
  /** Opens the download page from this window; false if it didn't. */
  openDownloadPage: (windowId: number) => boolean;
};

/** What the Settings calls reach in main (P2.9b). */
export type SettingsDeps = {
  getPrefs: () => DesktopPrefs;
  setPrefs: (patch: PrefsPatch) => Promise<DesktopPrefs>;
  openSettings: (pane: SettingsPane | undefined) => void;
  backupStatus: () => Promise<BackupStatus>;
  backupNow: () => Promise<{ started: boolean }>;
  showSnapshots: () => Promise<boolean>;
  about: () => Promise<AboutInfo>;
  /** Opens Help › What's New, or brings it forward (P3.4). */
  openWhatsNew: () => void;
  /** The readable backup folder (the mirror): main's picker and Show. */
  chooseBackupFolder: () => Promise<CallResult<"backup.chooseFolder">>;
  showBackupFolder: () => Promise<boolean>;
  /** Restore from backup…: main's picker, then the picked files. */
  restoreFromBackup: () => Promise<CallResult<"backup.restore">>;
  /** Export all…: main's folder picker, then a background export. */
  exportAll: () => Promise<CallResult<"backup.exportAll">>;
  exportStatus: () => CallResult<"backup.exportStatus">;
  cancelExport: () => void;
  showExport: () => Promise<boolean>;
  /** Moves the brake's held files to `Deleted/` now. */
  releaseHeldBackups: () => Promise<boolean>;
};

export type DocHandler = (
  windowId: number,
  raw: unknown,
) => Promise<IpcResult<unknown>>;

/**
 * What a library call costs against its window's budget: the rows it
 * names (a move's items, a renumber's keys, a snippet request's ids),
 * at least 1. Its guard already capped them.
 */
export function libraryCost(args: unknown): number {
  const record = args as Record<string, unknown>;
  for (const field of ["items", "keys", "ids"]) {
    const list = record[field];
    if (Array.isArray(list)) return Math.max(1, list.length);
  }
  return 1;
}

/** The storage worker's owner id for a window. */
export const ownerOf = (windowId: number) => `w${windowId}`;

/** A rejection from the worker client becomes its code; anything else is a dead transport. */
export function errorCodeOf(error: unknown): ErrorCode {
  const code = (error as { code?: unknown } | null)?.code;
  return isErrorCode(code) ? code : "library_unavailable";
}

export type DocHandlers = {
  /** The raw per-channel handlers (no build gate), for tests. */
  handlers: Record<CallChannel, DocHandler>;
  /**
   * What the IPC adapter calls: refuses every channel but `app.hello` with
   * `build_mismatch` until this window's preload has said hello with the
   * same build (architecture §7 `IPC_BUILD`).
   */
  dispatch(
    channel: CallChannel,
    windowId: number,
    raw: unknown,
  ): Promise<IpcResult<unknown>>;
  /** The window loaded a new page (reload, crash): it must say hello again. */
  forgetWindow(windowId: number): void;
  /**
   * The window closed. Its page generation is kept (window ids are never
   * reused): a library call the old page queued must still see a newer
   * generation when its turn comes, and never run.
   */
  closeWindow(windowId: number): void;
};

export function createDocHandlers(deps: DocHandlerDeps): DocHandlers {
  const greeted = new Set<number>();
  const derive = createDeriveHandlers(deps);
  const renames = createRenameForwarding({
    registry: deps.registry,
    send: (windowId, request) =>
      deps.sendRenameRequest?.(windowId, request) ?? false,
  });
  /**
   * Each window's page generation: a reset (reload, crash) moves it on, so
   * a reply the old page was waiting for can't touch the new page's claims.
   */
  const generations = new Map<number, number>();
  const widthReset: WidthReset = { current: null };
  const handlers = createRawHandlers(
    deps,
    greeted,
    derive,
    renames,
    generations,
    widthReset,
  );
  const forgetWidthReset = (windowId: number) => {
    if (widthReset.current?.windowId === windowId) widthReset.current = null;
  };
  return {
    handlers,
    dispatch(channel, windowId, raw) {
      if (channel !== "app.hello" && !greeted.has(windowId))
        return Promise.resolve(fail("build_mismatch"));
      return handlers[channel](windowId, raw);
    },
    forgetWindow(windowId) {
      greeted.delete(windowId);
      deps.remoteImages?.forgetWindow(windowId);
      forgetWidthReset(windowId);
      derive.forgetWindow(windowId);
      renames.forgetWindow(windowId);
      // The old page's queued library calls see the new generation when
      // their turn comes and never run (`budgeted`). Its spent budget
      // stays: a page can reload itself, so a reset here would let it
      // reload its way past the budget.
      generations.set(windowId, (generations.get(windowId) ?? 0) + 1);
    },
    closeWindow(windowId) {
      greeted.delete(windowId);
      deps.remoteImages?.forgetWindow(windowId);
      forgetWidthReset(windowId);
      derive.closeWindow(windowId);
      renames.forgetWindow(windowId);
      generations.set(windowId, (generations.get(windowId) ?? 0) + 1);
    },
  };
}

function createRawHandlers(
  deps: DocHandlerDeps,
  greeted: Set<number>,
  derive: DeriveHandlers,
  renames: ReturnType<typeof createRenameForwarding>,
  generations: Map<number, number> = new Map(),
  widthReset: WidthReset = { current: null },
): Record<CallChannel, DocHandler> {
  const { registry, call, focusWindow, files, settings, updates, sharing } =
    deps;
  const build = deps.build ?? IPC_BUILD;

  /** The What's New pill went to a window this launch (OB3). */
  let whatsNewHandedOut = false;

  const forward = async <T>(run: () => Promise<T>): Promise<IpcResult<T>> => {
    try {
      return ok(await run());
    } catch (error) {
      return fail(errorCodeOf(error));
    }
  };

  /** Validates, then runs `handle` with typed arguments. */
  const typed =
    <C extends CallChannel>(
      channel: C,
      handle: (
        windowId: number,
        args: CallArgs<C>,
      ) => Promise<IpcResult<CallResult<C>>>,
    ): DocHandler =>
    async (windowId, raw) => {
      if (!calls[channel].req(raw)) return fail("invalid_argument");
      return handle(windowId, raw as CallArgs<C>);
    };

  const requireHolder = (docId: string, windowId: number) =>
    registry.holds(docId, windowId) ? null : fail("forbidden");

  const generationOf = (windowId: number) => generations.get(windowId) ?? 0;

  const identity = createIdentityHandlers({
    read: () => call("readIdentity", {}),
    write: (json) => call("writeIdentity", { json }),
  });
  /** A storage failure in a handler that answers `IpcResult` itself. */
  const settle = async <T>(
    run: () => Promise<IpcResult<T>>,
  ): Promise<IpcResult<T>> => {
    try {
      return await run();
    } catch (error) {
      return fail(errorCodeOf(error));
    }
  };

  /**
   * Each window's share of the worker (`window-work.ts`): the worker is one
   * thread, and every window's saves wait behind a long library call, so
   * no window may keep it busy (a quit flush has 3 s).
   */
  const work = new WindowWork({
    maxPending: LIBRARY_MAX_PENDING,
    rows: LIBRARY_BUDGET_UNITS,
    timeMs: LIBRARY_BUDGET_TIME_MS,
    windowMs: LIBRARY_BUDGET_WINDOW_MS,
    timeoutMs: LIBRARY_CALL_TIMEOUT_MS,
    now: deps.now,
    onRefused: (windowId, reason) =>
      deps.log?.(`library_rate_limited_${reason}`, { window: windowId }),
  });

  /**
   * Runs a window's library work in its turn, or refuses it. The page that
   * asked is the one current when the call arrived: if the window reset
   * (reload, crash) before its turn came, the task never runs, so a call
   * the old page queued can't claim or write anything for the new one.
   */
  const budgeted = async <T>(
    windowId: number,
    rows: number,
    task: (meter: WorkMeter) => Promise<IpcResult<T>>,
  ): Promise<IpcResult<T>> => {
    const generation = generationOf(windowId);
    const result = await work.run(windowId, rows, (meter) =>
      generationOf(windowId) === generation
        ? task(meter)
        : Promise.resolve(fail("forbidden")),
    );
    if (result === REFUSED) return fail("rate_limited");
    if (result === TIMED_OUT) return fail("library_unavailable");
    return result;
  };

  /**
   * The library port (`index.<op>`): the guard ran and the window has
   * budget left, so the arguments go to storage op `<op>` as they are.
   * Metadata only: content writes stay behind the registry (`doc.*`), and
   * the engine refuses to purge an open document or one not in Trash.
   */
  const library = Object.fromEntries(
    (Object.keys(LIBRARY_OPS) as LibraryChannel[]).map((channel) => [
      channel,
      typed(channel, async (windowId, args) => {
        // Only Trash and Delete may wait on a prompt. Any other call must
        // not yield first, or a later call (a reset page's doc.open) could
        // take its place in the window's queue.
        if (deps.beforeLibrary && PROMPTED_LIBRARY_CHANNELS.has(channel)) {
          const refused = await deps.beforeLibrary(windowId, channel, args);
          if (refused) return refused;
        }
        if (deps.libraryDown?.()) return fail("library_unavailable");
        return budgeted(windowId, libraryCost(args), (meter) =>
          forward(() => call(LIBRARY_OPS[channel], args as never, meter)),
        );
      }),
    ]),
  ) as Record<LibraryChannel, DocHandler>;

  return {
    ...library,

    "app.hello": typed("app.hello", async (windowId, { build: theirs }) => {
      if (theirs !== build) {
        greeted.delete(windowId);
        return fail("build_mismatch");
      }
      greeted.add(windowId);
      return ok({
        docId: deps.windowDoc(windowId),
        appFocused: deps.appFocused?.() ?? true,
      });
    }),

    "app.flushed": typed("app.flushed", async (windowId, { requestId }) => {
      deps.onFlushed?.(windowId, requestId);
      return ok(null);
    }),

    // A load reads the whole document, so it spends the window's budget
    // like library work (a page re-opening what it holds, in a loop).
    "doc.open": typed("doc.open", async (windowId, { docId }) =>
      budgeted(windowId, 1, async (meter) => {
        const claimed = registry.claim(docId, windowId);
        if (!claimed.ok) {
          focusWindow(claimed.holder);
          return fail("already_open");
        }
        const generation = generationOf(windowId);
        const result = await forward(() =>
          call("load", { docId, owner: ownerOf(windowId) }, meter),
        );
        // A load that fails leaves the document closed, unless main opened
        // this window for it (the window keeps its document either way),
        // or the page that asked is gone (the new one's claims stay).
        if (
          !result.ok &&
          deps.windowDoc(windowId) !== docId &&
          generationOf(windowId) === generation
        )
          registry.release(docId, windowId);
        return result;
      }),
    ),

    "doc.append": typed("doc.append", async (windowId, { docId, record }) => {
      const refused = requireHolder(docId, windowId);
      if (refused) return refused;
      deps.onContentWrite?.();
      // `remote` is an advisory label (SEC-011): it authorises nothing.
      // Once the share is gone (stopped, left, kept as Local) a batch the
      // provider queued earlier is still the person's content: it is
      // stored as `local`, never refused, so later edits are not stuck
      // behind it.
      const stored =
        record.origin === "remote" &&
        (await call("getRemote", { docId }).catch(() => null)) === null
          ? { ...record, origin: "local" as const }
          : record;
      return forward(() =>
        call("append", { docId, owner: ownerOf(windowId), record: stored }),
      );
    }),

    "doc.compact": typed(
      "doc.compact",
      async (windowId, { docId, state, upToSeq }) => {
        const refused = requireHolder(docId, windowId);
        if (refused) return refused;
        return forward(() =>
          call("compact", {
            docId,
            owner: ownerOf(windowId),
            state,
            upToSeq,
          }),
        );
      },
    ),

    "doc.close": typed("doc.close", async (windowId, { docId }) => {
      const refused = requireHolder(docId, windowId);
      if (refused) return refused;
      const generation = generationOf(windowId);
      const result = await forward(() =>
        call("close", { docId, owner: ownerOf(windowId) }),
      );
      // A reply to a page that reloaded meanwhile: the reset released this
      // claim already, and the new page may hold the document again.
      if (generationOf(windowId) === generation)
        registry.release(docId, windowId);
      return result;
    }),

    "shell.openLink": typed("shell.openLink", async (windowId, { url }) =>
      ok({ opened: deps.openLink?.(windowId, url) ?? false }),
    ),

    "app.openWindow": typed("app.openWindow", async (windowId, { docId }) =>
      forward(async () => ({
        opened: (await deps.openWindow?.(windowId, docId)) ?? false,
      })),
    ),

    // File operations (P2.8b): paths never cross; see `file-ops.ts`.
    "dialog.import": typed("dialog.import", async (windowId, args) =>
      files ? files.pick(windowId, args) : fail("forbidden"),
    ),
    "import.offered": typed("import.offered", async (windowId) =>
      files ? ok(files.takeOffered(windowId)) : fail("forbidden"),
    ),
    "import.read": typed("import.read", async (windowId, args) =>
      files ? files.read(windowId, args) : fail("forbidden"),
    ),
    "import.commit": typed("import.commit", async (windowId, args) =>
      files ? files.commit(windowId, args) : fail("forbidden"),
    ),
    "import.findSources": typed(
      "import.findSources",
      async (_windowId, args) =>
        files ? files.findSources(args) : fail("forbidden"),
    ),
    "restore.listDays": typed("restore.listDays", async () =>
      files ? files.listDays() : fail("forbidden"),
    ),
    "restore.readDay": typed("restore.readDay", async (_windowId, args) =>
      files ? files.readDay(args) : fail("forbidden"),
    ),
    "dialog.export": typed("dialog.export", async (windowId, args) =>
      files ? files.exportFile(windowId, args) : fail("forbidden"),
    ),
    "shell.reveal": typed("shell.reveal", async (windowId, args) =>
      files ? files.reveal(windowId, args) : fail("forbidden"),
    ),
    "share.file": typed("share.file", async (windowId, args) =>
      files ? files.share(windowId, args) : fail("forbidden"),
    ),

    // Images (P2.6b): the guard capped size and type; the worker sniffs and
    // rehashes before anything is written. A put and a recount are content
    // writes behind the holder check, like `doc.append`; `has` is a read any
    // window may make, so it spends the window's budget by hash count.
    "asset.put": typed(
      "asset.put",
      async (windowId, { docId, bytes, mime, hex, origin }) => {
        const refused = requireHolder(docId, windowId);
        if (refused) return refused;
        return forward(() =>
          call("putAsset", {
            owner: ownerOf(windowId),
            input: { docId, bytes, mime, hex, origin },
          }),
        );
      },
    ),

    "asset.has": typed("asset.has", async (windowId, { hexes }) =>
      budgeted(windowId, Math.max(1, hexes.length), (meter) =>
        forward(() => call("hasAssets", { hexes }, meter)),
      ),
    ),

    "asset.recount": typed(
      "asset.recount",
      async (windowId, { docId, hexes }) => {
        const refused = requireHolder(docId, windowId);
        if (refused) return refused;
        return forward(() =>
          call("recountAssets", { docId, owner: ownerOf(windowId), hexes }),
        );
      },
    ),

    // Remote images (OF2 follow-up): the consent is a `doc_view` write
    // behind the holder check, like the document's content.
    "remoteImages.get": typed(
      "remoteImages.get",
      async (windowId, { docId }) => {
        const refused = requireHolder(docId, windowId);
        if (refused) return refused;
        return forward(async () => ({
          on: await call("remoteImages", { docId }),
          token: deps.remoteImages?.tokenFor(windowId, docId) ?? "",
        }));
      },
    ),

    "remoteImages.set": typed(
      "remoteImages.set",
      async (windowId, { docId, on }) => {
        const refused = requireHolder(docId, windowId);
        if (refused) return refused;
        return forward(() => call("setRemoteImages", { docId, on }));
      },
    ),

    "remoteImages.allowOne": typed(
      "remoteImages.allowOne",
      async (windowId, { docId, src }) => {
        const refused = requireHolder(docId, windowId);
        if (refused) return refused;
        if (!isFetchableUrl(src, { exemptAuthority: deps.exemptAuthority }))
          return fail("invalid_argument");
        deps.remoteImages?.allow(windowId, docId, src);
        return ok(null);
      },
    ),

    // Version history (P4.8): library work, in the window's budget. A save
    // reads the whole stored document, like a load.
    "versions.list": typed("versions.list", async (windowId, { docId }) =>
      budgeted(windowId, 1, (meter) =>
        forward(async () =>
          // Only what the list shows: no document id or seq leaves main.
          (await call("listVersions", { docId }, meter)).map(
            ({ id, createdAt, kind, label, sizeBytes }) => ({
              id,
              createdAt,
              kind,
              label,
              sizeBytes,
            }),
          ),
        ),
      ),
    ),

    "versions.read": typed("versions.read", async (windowId, { docId, id }) =>
      budgeted(windowId, 1, (meter) =>
        forward(() => call("readVersion", { docId, id }, meter)),
      ),
    ),

    "versions.save": typed(
      "versions.save",
      async (windowId, { docId, kind, label }) =>
        budgeted(windowId, 1, (meter) =>
          forward(async () => ({
            id: (
              await call(
                "saveVersion",
                {
                  docId,
                  input:
                    kind === "labelled"
                      ? { kind, label: label ?? "" }
                      : { kind: "auto" },
                },
                meter,
              )
            ).id,
          })),
        ),
    ),

    "doc.flush": typed("doc.flush", async (windowId) =>
      budgeted(windowId, 1, (meter) => forward(() => call("flush", {}, meter))),
    ),

    "doc.lineage": typed("doc.lineage", async (windowId, { docId }) => {
      const refused = requireHolder(docId, windowId);
      if (refused) return refused;
      return forward(async () => {
        const [identity, remote] = await Promise.all([
          call("docIdentity", { docId }),
          call("getRemote", { docId }),
        ]);
        return {
          lineage: identity.lineage,
          share: remote
            ? {
                role:
                  remote.role === "view" || remote.status === "view_only"
                    ? ("view" as const)
                    : ("edit" as const),
                owner: remote.owner,
              }
            : null,
        };
      });
    }),

    "app.menuState": typed("app.menuState", async (windowId, state) => {
      deps.onMenuState?.(windowId, state);
      return ok(null);
    }),

    "app.popupMenu": typed("app.popupMenu", async (windowId, { x, y }) => {
      deps.popupMenu?.(windowId, x, y);
      return ok(null);
    }),

    "prefs.get": typed("prefs.get", async () =>
      settings ? ok(settings.getPrefs()) : fail("library_unavailable"),
    ),

    "prefs.set": typed("prefs.set", async (_windowId, patch) =>
      settings
        ? forward(() => settings.setPrefs(patch))
        : fail("library_unavailable"),
    ),

    // Per-document view (P2.9c-2): the guard allowed only the four widths
    // or null. A read spends the window's budget; a write is the holder's.
    "view.get": typed("view.get", async (windowId, { docId }) =>
      budgeted(windowId, 1, (meter) =>
        forward(async () => ({
          width: await call("docWidth", { docId }, meter),
        })),
      ),
    ),

    "view.setWidth": typed(
      "view.setWidth",
      async (windowId, { docId, width }) => {
        const refused = requireHolder(docId, windowId);
        if (refused) return refused;
        return forward(() => call("setDocWidth", { docId, width }));
      },
    ),

    // Settings › Page "Reset them" (preferences §5.8); the channel check
    // keeps these to the Settings window. Undo puts back the last reset's
    // widths, kept here, never sent by the renderer.
    "view.widthCount": typed("view.widthCount", async () =>
      forward(async () => ({ count: await call("docWidthCount", {}) })),
    ),

    "view.resetWidths": typed("view.resetWidths", async (windowId) =>
      forward(async () => {
        const rows = await call("clearDocWidths", {});
        // A second reset (a double click) clears nothing: it must not
        // replace the first one's Undo with an empty one.
        if (rows.length > 0) widthReset.current = { windowId, rows };
        deps.docWidthsChanged?.();
        return { count: rows.length };
      }),
    ),

    "view.undoResetWidths": typed("view.undoResetWidths", async (windowId) =>
      forward(async () => {
        const last = widthReset.current;
        if (!last || last.windowId !== windowId) return { count: 0 };
        const count = await call("restoreDocWidths", { rows: last.rows });
        // Only after the restore landed: a failed one can be retried.
        if (widthReset.current === last) widthReset.current = null;
        deps.docWidthsChanged?.();
        return { count };
      }),
    ),

    "settings.open": typed("settings.open", async (_windowId, { pane }) => {
      settings?.openSettings(pane);
      return ok(null);
    }),

    "backup.status": typed("backup.status", async () =>
      settings
        ? forward(() => settings.backupStatus())
        : fail("library_unavailable"),
    ),

    "backup.now": typed("backup.now", async () =>
      settings
        ? forward(() => settings.backupNow())
        : fail("library_unavailable"),
    ),

    "backup.showSnapshots": typed("backup.showSnapshots", async () =>
      settings
        ? forward(async () => ({ opened: await settings.showSnapshots() }))
        : fail("library_unavailable"),
    ),

    "app.about": typed("app.about", async () =>
      settings ? forward(() => settings.about()) : fail("library_unavailable"),
    ),
    "app.whatsNew": typed("app.whatsNew", async () => {
      if (!settings) return fail("library_unavailable");
      settings.openWhatsNew();
      return ok(null);
    }),

    // The update feed (P3.3).
    "update.status": typed("update.status", async () =>
      updates ? ok(updates.status()) : fail("forbidden"),
    ),
    "update.check": typed("update.check", async () => {
      if (!updates) return fail("forbidden");
      updates.check();
      return ok(updates.status());
    }),
    "update.download": typed("update.download", async () => {
      if (!updates) return fail("forbidden");
      updates.download();
      return ok(updates.status());
    }),
    "update.restart": typed("update.restart", async () =>
      updates ? ok({ restarting: updates.restart() }) : fail("forbidden"),
    ),
    "update.openDownloadPage": typed(
      "update.openDownloadPage",
      async (windowId) =>
        updates
          ? ok({ opened: updates.openDownloadPage(windowId) })
          : fail("forbidden"),
    ),

    "app.backupHealth": typed("app.backupHealth", async () =>
      forward(async () => (deps.backupHealth ? deps.backupHealth() : null)),
    ),

    "backup.revealDoc": typed(
      "backup.revealDoc",
      async (windowId, { docId }) =>
        deps.revealBackup
          ? forward(async () => ({
              outcome: (await deps.revealBackup?.(windowId, docId)) ?? "gone",
            }))
          : fail("library_unavailable"),
    ),

    "app.takeNotice": typed("app.takeNotice", async (windowId) =>
      ok(deps.takeNotice?.(windowId) ?? null),
    ),

    "app.exportCancel": typed("app.exportCancel", async (windowId) => {
      deps.windowExport?.cancel(windowId);
      return ok(null);
    }),

    "app.showExport": typed("app.showExport", async (windowId) =>
      forward(async () => ({
        opened: (await deps.windowExport?.show(windowId)) ?? false,
      })),
    ),

    "backup.chooseFolder": typed("backup.chooseFolder", async () =>
      settings
        ? forward(() => settings.chooseBackupFolder())
        : fail("library_unavailable"),
    ),

    "backup.releaseHeld": typed("backup.releaseHeld", async () =>
      settings
        ? forward(async () => ({
            started: await settings.releaseHeldBackups(),
          }))
        : fail("library_unavailable"),
    ),

    "backup.showFolder": typed("backup.showFolder", async () =>
      settings
        ? forward(async () => ({ opened: await settings.showBackupFolder() }))
        : fail("library_unavailable"),
    ),

    "backup.restore": typed("backup.restore", async () =>
      settings
        ? forward(() => settings.restoreFromBackup())
        : fail("library_unavailable"),
    ),

    "backup.exportAll": typed("backup.exportAll", async () =>
      settings
        ? forward(() => settings.exportAll())
        : fail("library_unavailable"),
    ),

    "backup.exportStatus": typed("backup.exportStatus", async () =>
      settings ? ok(settings.exportStatus()) : fail("library_unavailable"),
    ),

    "backup.exportCancel": typed("backup.exportCancel", async () => {
      settings?.cancelExport();
      return ok(null);
    }),

    "backup.showExport": typed("backup.showExport", async () =>
      settings
        ? forward(async () => ({ opened: await settings.showExport() }))
        : fail("library_unavailable"),
    ),
    "derive.next": derive["derive.next"],
    "derive.put": derive["derive.put"],
    "derive.release": derive["derive.release"],

    "app.showDocument": typed(
      "app.showDocument",
      async (windowId, { docId }) => {
        const refused = docId === null ? null : requireHolder(docId, windowId);
        if (refused) return refused;
        deps.showDocument?.(windowId, docId);
        return ok(null);
      },
    ),

    "doc.rename": typed("doc.rename", async (windowId, { docId, title }) => {
      // The window's library budget pays for the request (a flood of
      // renames is refused like any library call); the wait for the
      // holder's answer runs outside its queue, so it never holds up the
      // window's other calls.
      const asked: { answer?: Promise<IpcResult<RenameAnswer>> } = {};
      const admitted = await budgeted(windowId, 1, async (meter) => {
        meter.ms = 0;
        asked.answer = renames.request(windowId, docId, title);
        return ok(null);
      });
      if (!admitted.ok) return admitted;
      return asked.answer ?? fail("forbidden");
    }),

    // Onboarding (OB1): the Playground's row and the first-run flag.
    "onboarding.state": typed("onboarding.state", async () => {
      if (deps.onboardingOff)
        return ok({ firstRun: false, playgroundId: null, whatsNew: null });
      return forward(async () => {
        const state = await call("onboarding", { ensurePlayground: true });
        const firstRun = !state.firstRunDone && state.playgroundId !== null;
        const current = deps.appVersion?.() ?? "";
        const decision = whatsNewDecision({
          current,
          lastSeen: state.lastSeenVersion,
          firstRun,
          notes: (deps.notesVersions ?? bundledNotesVersions)(),
        });
        if (decision.markSeen && current !== state.lastSeenVersion)
          await call("setLastSeenVersion", { version: current }).catch(
            () => null,
          );
        // One pill per launch: only the first window to ask gets it.
        const whatsNew = whatsNewHandedOut ? null : decision.release;
        if (whatsNew) whatsNewHandedOut = true;
        return { firstRun, playgroundId: state.playgroundId, whatsNew };
      });
    }),

    "onboarding.whatsNewShown": typed("onboarding.whatsNewShown", async () => {
      const current = deps.appVersion?.() ?? "";
      if (!parseVersion(current)) return fail("invalid_argument");
      return forward(() => call("setLastSeenVersion", { version: current }));
    }),

    "onboarding.openWhatsNew": typed("onboarding.openWhatsNew", async () => {
      if (!settings) return fail("library_unavailable");
      settings.openWhatsNew();
      return ok(null);
    }),

    "onboarding.done": typed("onboarding.done", async () =>
      forward(() => call("setFirstRunDone", {})),
    ),

    "doc.renamed": typed(
      "doc.renamed",
      async (windowId, { requestId, ok: done, code }) =>
        renames.answer(windowId, requestId, done, code)
          ? ok(null)
          : fail("forbidden"),
    ),

    // Sharing (P4.4a, `share-handlers.ts`): holder-checked, rate-limited.
    "share.info": typed("share.info", async (windowId) =>
      sharing ? sharing.handlers.info(windowId) : fail("shares_off"),
    ),
    "share.start": typed("share.start", async (windowId, args) =>
      sharing ? sharing.handlers.start(windowId, args) : fail("shares_off"),
    ),
    "share.commit": typed("share.commit", async (windowId, args) =>
      sharing ? sharing.handlers.commit(windowId, args) : fail("shares_off"),
    ),
    "share.cancel": typed("share.cancel", async (windowId, args) =>
      sharing ? sharing.handlers.cancel(windowId, args) : fail("shares_off"),
    ),
    "share.state": typed("share.state", async (windowId, args) =>
      sharing ? sharing.handlers.state(windowId, args) : fail("shares_off"),
    ),
    "share.links": typed("share.links", async (windowId, args) =>
      sharing ? sharing.handlers.links(windowId, args) : fail("shares_off"),
    ),
    "share.connection": typed("share.connection", async (windowId, args) =>
      sharing
        ? sharing.handlers.connection(windowId, args)
        : fail("shares_off"),
    ),
    "share.reset": typed("share.reset", async (windowId, args) =>
      sharing ? sharing.handlers.reset(windowId, args) : fail("shares_off"),
    ),
    "share.viewOnly": typed("share.viewOnly", async (windowId, args) =>
      sharing ? sharing.handlers.viewOnly(windowId, args) : fail("shares_off"),
    ),
    "share.stop": typed("share.stop", async (windowId, args) =>
      sharing ? sharing.handlers.stop(windowId, args) : fail("shares_off"),
    ),
    "share.stopSyncing": typed("share.stopSyncing", async (windowId, args) =>
      sharing
        ? sharing.handlers.stopSyncing(windowId, args)
        : fail("shares_off"),
    ),
    "share.join": typed("share.join", async (windowId, { url }) =>
      sharing
        ? sharing.handlers.join(
            windowId,
            parseJoinText(url, deps.shareHost ?? DEFAULT_SHARE_HOST),
          )
        : fail("shares_off"),
    ),
    "share.fork": typed("share.fork", async (windowId, args) =>
      sharing ? sharing.handlers.fork(windowId, args) : fail("shares_off"),
    ),
    // Images in live documents (P4.4d, `share-assets.ts`).
    "share.syncAssets": typed("share.syncAssets", async (windowId, args) =>
      sharing
        ? sharing.handlers.syncAssets(windowId, args)
        : fail("shares_off"),
    ),
    "share.fetchAssets": typed("share.fetchAssets", async (windowId, args) =>
      sharing
        ? sharing.handlers.fetchAssets(windowId, args)
        : fail("shares_off"),
    ),
    "share.setStatus": typed("share.setStatus", async (windowId, args) =>
      sharing ? sharing.handlers.setStatus(windowId, args) : fail("shares_off"),
    ),
    "consent.info": typed("consent.info", async (windowId) =>
      sharing ? sharing.consent.info(windowId) : fail("forbidden"),
    ),
    "consent.answer": typed("consent.answer", async (windowId, args) =>
      sharing ? sharing.consent.answer(windowId, args) : fail("forbidden"),
    ),

    // Identity (P4.0): F2-checked in main, stored in `meta('identity')`.
    "identity.get": typed("identity.get", async () =>
      settle(() => identity.get()),
    ),
    "identity.set": typed("identity.set", async (_windowId, args) =>
      settle(() => identity.set(args)),
    ),
  };
}
