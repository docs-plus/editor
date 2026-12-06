/**
 * The typed bridge between a renderer and main (desktop architecture §7).
 * Every channel is declared once, here, with the guard main runs on its
 * request. Main validates, the preload only forwards, and the renderer
 * trusts replies, so the renderer bundle carries no guard code.
 *
 * Request and result shapes for `doc.*` match `DocStoreCalls` in
 * `lib/platform/desktop/rpc-doc-store.ts`, so the renderer's `IpcDocStore`
 * is `createRpcDocStore` over `window.tinydocy.invoke` with a channel map
 * ({@link DOC_STORE_CHANNELS}).
 *
 * The library port's calls are `index.<op>`, one per storage op that
 * `RpcLibraryIndex` sends (P2.6e `LibraryOp`), with the op's own argument
 * shape: main checks the guard and forwards the arguments unchanged
 * ({@link LIBRARY_CHANNELS}). P2.6b adds `asset.*`; later PRs add
 * `dialog.*` and `prefs.*` here, each with its guard.
 */
import { RENDERER_ORIGINS } from "./doc-origins";
import type { ErrorCode, IpcResult } from "./errors";
import {
  arr,
  bool,
  bytes,
  type Guard,
  hex32,
  hex64,
  type Infer,
  int,
  isoDate,
  nullable,
  numberIn,
  obj,
  oneOf,
  opt,
  safeId,
  str,
  unique,
  uuid,
} from "./guard";
import {
  ASSET_MIME_TYPES,
  MAX_ASSET_BYTES,
  MAX_ASSET_HASHES,
  MAX_BATCH_BYTES,
  MAX_BUILD_ID_LENGTH,
  MAX_DERIVE_SKIP,
  MAX_DERIVED_CONTEXT,
  MAX_DERIVED_ROWS,
  MAX_DERIVED_TEXT,
  MAX_DOC_BYTES,
  MAX_DOC_SCHEMA,
  MAX_ERROR_CODE_LENGTH,
  MAX_EXPORT_BYTES,
  MAX_EXPORT_IMAGES,
  MAX_FILE_NAME_LENGTH,
  MAX_IDENTITY_COLOR_LENGTH,
  MAX_IDENTITY_NAME_LENGTH,
  MAX_IMPORT_FILES,
  MAX_IMPORT_PATH_LENGTH,
  MAX_IMPORT_STATE_BYTES,
  MAX_IMPORT_TAGS,
  MAX_LIBRARY_ITEMS,
  MAX_LINK_LENGTH,
  MAX_NAME_LENGTH,
  MAX_PLACE_LENGTH,
  MAX_QUERY_LENGTH,
  MAX_SHARE_FETCH_HASHES,
  MAX_SNIPPET_IDS,
  MAX_SNIPPET_LENGTH,
  MAX_SORT_KEY_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_VERSION_LABEL,
  MAX_VIEW_COLUMN_LENGTH,
  MAX_VIEW_JSON_LENGTH,
} from "./limits";
import {
  MENU_INTENTS,
  MENU_PAGE_FONTS,
  MENU_PAGE_WIDTHS,
  type MenuState,
} from "./menu-intents";
import {
  APPEARANCES,
  type DesktopPrefs,
  SETTINGS_PANES,
  ZOOM_LEVELS,
} from "./prefs-contract";
import {
  UPDATE_CHANNELS,
  UPDATE_MODES,
  UPDATE_PHASES,
  UPDATE_REFUSALS,
  type UpdateStatus,
} from "./update-contract";

/** Replaced with the git SHA by `desktop/build/build.ts` (`define`). */
declare const __TINYDOCY_IPC_BUILD__: string | undefined;

/**
 * The build both sides were made from. The preload sends it in `app.hello`
 * and main refuses a mismatch (`build_mismatch`). "dev" when not bundled.
 */
export const IPC_BUILD: string =
  typeof __TINYDOCY_IPC_BUILD__ === "string" ? __TINYDOCY_IPC_BUILD__ : "dev";

const docId = obj({ docId: uuid });

const appendRecordShape = obj({
  origin: oneOf(RENDERER_ORIGINS),
  update: bytes(MAX_BATCH_BYTES),
  title: opt(str(MAX_TITLE_LENGTH)),
  snippet: opt(str(MAX_SNIPPET_LENGTH)),
  schemaTo: opt(int(0, MAX_DOC_SCHEMA)),
});

/**
 * One renderer append: an origin the renderer produces (SEC-011; an
 * advisory label that authorises nothing, `doc-origins.ts`), and a
 * `schemaTo` only on a migration batch, the only kind `local-session`
 * gives one (`batcher.push("migration", …, schemaTo)`).
 */
const appendRecord = ((value: unknown) =>
  appendRecordShape(value) &&
  (value.schemaTo === undefined ||
    value.origin === "migration")) as typeof appendRecordShape;

const empty = obj({});

/** An export's size with its images, and the cap it is over (bytes). */
export type ExportTooLarge = { bytes: number; limit: number };

/** What a single-document export writes (P2.8b; HTML since P2.8+). */
export const EXPORT_FORMATS = ["md", "tinydoc", "html"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const exportShape = obj({
  name: str(MAX_FILE_NAME_LENGTH),
  format: oneOf(EXPORT_FORMATS),
  data: bytes(MAX_EXPORT_BYTES),
  docId: opt(safeId),
  /**
   * Markdown only (P2.8+): the bytes of inline (`data:`) images, which the
   * renderer swapped for their `asset:` refs. Main checks each digest and
   * type and writes them to the image folder with the stored ones.
   */
  images: opt(
    arr(obj({ hex: hex64, bytes: bytes(MAX_ASSET_BYTES) }), MAX_EXPORT_IMAGES),
  ),
});
const exportRequest = ((value: unknown) =>
  exportShape(value) &&
  (value.format !== "tinydoc" || value.docId !== undefined) &&
  (value.images === undefined || value.format === "md")) as typeof exportShape;

const revealShape = obj({
  target: opt(oneOf(["library"] as const)),
  token: opt(uuid),
});
const guardRevealTarget = ((value: unknown) =>
  revealShape(value) &&
  (value.target === undefined) !==
    (value.token === undefined)) as typeof revealShape;
const byId = obj({ id: safeId });
const keys = obj({
  keys: unique(
    arr(obj({ id: safeId, key: str(MAX_SORT_KEY_LENGTH) }), MAX_LIBRARY_ITEMS),
    (entry) => entry.id,
  ),
});
const viewColumn = nullable(str(MAX_VIEW_COLUMN_LENGTH));
const query = obj({ query: str(MAX_QUERY_LENGTH) });
const docTag = obj({ docId: safeId, tagId: safeId });

/**
 * The library port's calls. Results are the engine's (`StorageOps` in
 * `desktop/storage/protocol.ts`, which this folder may not import), so
 * they are typed on the renderer side, by `LibraryCall`.
 *
 * New rows a renderer creates carry UUIDs it minted (the port answers
 * synchronously); its `kind` is `doc` or `template` (TM1, onboarding
 * design §3.2), never anything else, and it never picks a `schema`. Rows
 * it acts on may have any engine id ({@link safeId}): that
 * is the engine's own bound, safe in SQL, file names and logs, and the
 * shared `LibraryIndex` contract's fixtures use such ids.
 *
 * Opening stays UUID-only (`doc.*`, `app.openWindow`): an opened id
 * becomes a window, a deep link (`tinydocy://local/<uuid>`, which
 * `launch-args.ts` accepts only as a UUID) and, with P2.8, a mirror file
 * name. Every document anything creates in a real library is a UUID
 * (`createDoc` mints one, the port mints one, a backup restore keeps the
 * backup's), so no openable row is left out.
 */
const libraryCalls = {
  "index.sidebar": { req: empty, res: null as unknown },
  "index.trashList": { req: empty, res: null as unknown },
  "index.placeViews": { req: empty, res: null as unknown },
  "index.createDoc": {
    req: obj({
      id: uuid,
      linkKey: opt(hex32),
      title: opt(str(MAX_TITLE_LENGTH)),
      folderId: opt(nullable(safeId)),
      sortKey: opt(str(MAX_SORT_KEY_LENGTH)),
      // TM1: a template is a library row with `kind = 'template'`.
      kind: opt(oneOf(["doc", "template"] as const)),
    }),
    res: null as unknown,
  },
  "index.createFolder": {
    req: obj({
      id: uuid,
      name: str(MAX_NAME_LENGTH),
      parentId: opt(nullable(safeId)),
      sortKey: opt(str(MAX_SORT_KEY_LENGTH)),
    }),
    res: null as unknown,
  },
  "index.renameFolder": {
    req: obj({ id: safeId, name: str(MAX_NAME_LENGTH) }),
    res: null as unknown,
  },
  "index.setFolderView": {
    req: obj({
      id: safeId,
      columns: obj({ sort: viewColumn, view: viewColumn, group: viewColumn }),
    }),
    res: null as unknown,
  },
  "index.moveItems": {
    req: obj({
      items: unique(
        arr(
          obj({ kind: oneOf(["doc", "folder"] as const), id: safeId }),
          MAX_LIBRARY_ITEMS,
        ),
        (item) => `${item.kind}:${item.id}`,
      ),
      folderId: nullable(safeId),
    }),
    res: null as unknown,
  },
  "index.trashFolder": { req: byId, res: null as unknown },
  "index.restoreFolder": { req: byId, res: null as unknown },
  "index.purgeFolder": { req: byId, res: null as unknown },
  "index.trashDoc": { req: byId, res: null as unknown },
  "index.restoreDoc": { req: byId, res: null as unknown },
  "index.purgeDoc": { req: byId, res: null as unknown },
  "index.markOpened": { req: byId, res: null as unknown },
  "index.createTag": {
    req: obj({
      name: str(MAX_NAME_LENGTH),
      color: opt(nullable(str(MAX_VIEW_COLUMN_LENGTH))),
      id: opt(uuid),
    }),
    res: null as unknown,
  },
  "index.renameTag": {
    req: obj({ id: safeId, name: str(MAX_NAME_LENGTH) }),
    res: null as unknown,
  },
  "index.mergeTags": {
    req: obj({ fromId: safeId, intoId: safeId }),
    res: null as unknown,
  },
  "index.addTag": { req: docTag, res: null as unknown },
  "index.removeTag": { req: docTag, res: null as unknown },
  "index.pinDoc": {
    req: obj({ id: safeId, pinKey: str(MAX_SORT_KEY_LENGTH) }),
    res: null as unknown,
  },
  "index.unpinDoc": { req: byId, res: null as unknown },
  "index.setPinKeys": { req: keys, res: null as unknown },
  "index.setSortKeys": { req: keys, res: null as unknown },
  "index.setPlaceView": {
    req: obj({
      place: str(MAX_PLACE_LENGTH),
      json: nullable(str(MAX_VIEW_JSON_LENGTH)),
    }),
    res: null as unknown,
  },
  "index.snippets": {
    req: obj({ ids: unique(arr(safeId, MAX_SNIPPET_IDS), (id) => id) }),
    res: null as unknown,
  },
  "index.searchTitles": { req: query, res: null as unknown },
  "index.searchHeadings": { req: query, res: null as unknown },
  // LK4: Linked from, the documents linking to one link key.
  "index.linkedFrom": { req: obj({ linkKey: hex32 }), res: null as unknown },
  // LK2: one document's headings for the ⌘K picker's heading step.
  "index.docHeadings": { req: byId, res: null as unknown },
  // LK4: the link card's snippet and heading for a closed document.
  "index.linkPeek": {
    req: obj({ id: safeId, tocId: nullable(str(MAX_DERIVED_TEXT)) }),
    res: null as unknown,
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * Library op → channel. `flush` is `doc.flush`: one flush covers every
 * write the window sent, content and metadata alike. Main forwards each
 * `index.<op>` to storage op `<op>`.
 */
export const LIBRARY_CHANNELS = {
  sidebar: "index.sidebar",
  trashList: "index.trashList",
  placeViews: "index.placeViews",
  createDoc: "index.createDoc",
  createFolder: "index.createFolder",
  renameFolder: "index.renameFolder",
  setFolderView: "index.setFolderView",
  moveItems: "index.moveItems",
  trashFolder: "index.trashFolder",
  restoreFolder: "index.restoreFolder",
  purgeFolder: "index.purgeFolder",
  trashDoc: "index.trashDoc",
  restoreDoc: "index.restoreDoc",
  purgeDoc: "index.purgeDoc",
  markOpened: "index.markOpened",
  createTag: "index.createTag",
  renameTag: "index.renameTag",
  mergeTags: "index.mergeTags",
  addTag: "index.addTag",
  removeTag: "index.removeTag",
  pinDoc: "index.pinDoc",
  unpinDoc: "index.unpinDoc",
  setPinKeys: "index.setPinKeys",
  setSortKeys: "index.setSortKeys",
  setPlaceView: "index.setPlaceView",
  snippets: "index.snippets",
  searchTitles: "index.searchTitles",
  searchHeadings: "index.searchHeadings",
  // LK4: Linked from.
  linkedFrom: "index.linkedFrom",
  docHeadings: "index.docHeadings",
  linkPeek: "index.linkPeek",
  flush: "doc.flush",
} as const satisfies Record<string, CallChannel>;

export type LibraryChannel = keyof typeof libraryCalls;

/** `index.<op>` → `<op>`, for main's forwarding handlers. */
export const LIBRARY_OPS = Object.fromEntries(
  Object.entries(LIBRARY_CHANNELS)
    .filter(([, channel]) => Object.hasOwn(libraryCalls, channel))
    .map(([op, channel]) => [channel, op]),
) as Record<LibraryChannel, Exclude<keyof typeof LIBRARY_CHANNELS, "flush">>;

/**
 * The window chrome's calls (P2.9a, UX §2.1, §2.4): the focused window's
 * state the native menu mirrors, and the Windows ≡ button (Alt, F10)
 * popping the application menu, which a hidden title bar has no bar for.
 */
const menuState: Guard<MenuState> = obj({
  hasDoc: opt(bool),
  hasSidebar: opt(bool),
  sidebar: opt(bool),
  outline: opt(bool),
  simpleToolbar: opt(bool),
  readingMode: opt(bool),
  spellcheck: opt(bool),
  canImport: opt(bool),
  canExport: opt(bool),
  playground: opt(bool),
  canSaveTemplate: opt(bool),
  pageWidth: opt(oneOf(MENU_PAGE_WIDTHS)),
  pageFont: opt(oneOf(MENU_PAGE_FONTS)),
  textSize: opt(int(1, 200)),
  minTextSize: opt(int(1, 200)),
  maxTextSize: opt(int(1, 200)),
});

const windowCalls = {
  "app.menuState": { req: menuState, res: null },
  "app.popupMenu": {
    req: obj({ x: int(0, 100_000), y: int(0, 100_000) }),
    res: null,
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * Settings (P2.9b, UX §7, preferences design §4.1): main's preferences,
 * opening the Settings window, backups and the About pane. No call takes a
 * path: main knows where the snapshots are, and the library folder is
 * P2.8b's `shell.reveal` with `{ target: "library" }`.
 */
const prefsPatch = obj({
  appearance: opt(oneOf(APPEARANCES)),
  zoom: opt(numberIn(ZOOM_LEVELS)),
  settingsPane: opt(oneOf(SETTINGS_PANES)),
  updates: opt(obj({ auto: opt(bool), channel: opt(oneOf(UPDATE_CHANNELS)) })),
});

export type BackupStatus = {
  /** The library folder, for display only (`~` for the home folder). */
  libraryPath: string;
  /** The newest daily snapshot's day (`YYYY-MM-DD`), or null. */
  lastCopy: string | null;
  /** How many daily snapshots are kept now. */
  copies: number;
  /** A copy is being written. */
  running: boolean;
  /** The last copy failed (a retry runs on the next idle pass). */
  failed: boolean;
  /** The library opened read-only: no copy can be taken. */
  readOnly: boolean;
} & BackupFolderStatus;

/** Why the readable backup folder isn't being written (plan §5.5). */
export type BackupProblem =
  | "permission"
  | "disk_full"
  | "missing"
  | "unsafe"
  | "unavailable";

/** A sync service that copies the backup folder (UX §5.1, informational). */
export type BackupCloud =
  | "icloud"
  | "onedrive"
  | "dropbox"
  | "google_drive"
  | "box"
  | "other";

/** Why a picked backup file wasn't restored. */
export type RestoreFailure =
  | "unsupported"
  | "unreadable"
  | "damaged"
  | "too_new"
  | "too_large";

/** What Restore from backup… did (base names only, never a path). */
export type RestoreReport = {
  restored: number;
  /** Already in the library: left as they are. */
  existing: number;
  /** Their document is in the Trash: left there (restore it from the Trash). */
  inTrash: number;
  failed: { name: string; reason: RestoreFailure }[];
  /** Restored documents some of whose images couldn't be found or stored. */
  imagesMissing: { name: string; count: number }[];
};

/** Export all… as the Settings window follows it (`backup.exportStatus`). */
export type ExportStatus = {
  running: boolean;
  /** Documents written so far, of `total`. */
  done: number;
  total: number;
  /** The export folder, for display only, once made. */
  folder: string | null;
  result: {
    outcome: "done" | "cancelled" | "failed";
    exported: number;
    total: number;
    markdownFailed: number;
    /** Documents whose files couldn't be written (the export went on). */
    failed: number;
    /** Documents deleted while the export ran. */
    skipped: number;
    problem: BackupProblem | null;
  } | null;
};

/** The readable backup folder (the mirror), in `backup.status`. */
export type BackupFolderStatus = {
  /** The backup folder, for display only (`~` for the home folder). */
  backupFolder: string;
  /** The service that syncs it, if one does. */
  backupCloud: BackupCloud | null;
  /** When the folder was last brought up to date (epoch ms), or null. */
  lastBackup: number | null;
  /** A pass is writing the folder now. */
  backupRunning: boolean;
  /** Why the last pass failed, or null. */
  backupProblem: BackupProblem | null;
  /**
   * Documents gone from the library whose backup files were kept in place
   * because too many went at once (the brake), or 0.
   */
  backupHeld: number;
};

export type AboutInfo = {
  version: string;
  electron: string;
  chrome: string;
  node: string;
  formatVersion: number | null;
};

const settingsCalls = {
  "prefs.get": { req: obj({}), res: {} as DesktopPrefs },
  "prefs.set": { req: prefsPatch, res: {} as DesktopPrefs },
  /** Opens Settings, or brings it forward, on a pane if one is named. */
  "settings.open": {
    req: obj({ pane: opt(oneOf(SETTINGS_PANES)) }),
    res: null,
  },
  "backup.status": { req: obj({}), res: {} as BackupStatus },
  /** Takes today's snapshot now (in the storage worker's copy thread). */
  "backup.now": { req: obj({}), res: {} as { started: boolean } },
  /** Shows the daily snapshots' folder in the file manager. */
  "backup.showSnapshots": { req: obj({}), res: {} as { opened: boolean } },
  "app.about": { req: obj({}), res: {} as AboutInfo },
  // P3.4: About › Release notes opens Help › What's New, the bundled notes.
  "app.whatsNew": { req: obj({}), res: null },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * The update feed (P3.3; UX §5.7, preferences rows 22–23). Main owns the
 * updater and the feed URL; no call takes a URL, a version or a path.
 * `update.check` and `update.download` answer at once and report progress
 * through `update.changed`. `update.restart` flushes every window, then
 * installs the downloaded update and relaunches; a document window may
 * send it too (the "ready" pill's [Restart Now]).
 */
const UPDATE_VERSION_LENGTH = 64;

const updateStatus: Guard<UpdateStatus> = obj({
  mode: oneOf(UPDATE_MODES),
  phase: oneOf(UPDATE_PHASES),
  version: str(UPDATE_VERSION_LENGTH),
  available: nullable(str(UPDATE_VERSION_LENGTH)),
  percent: nullable(int(0, 100)),
  checkedAt: nullable(int()),
  channel: oneOf(UPDATE_CHANNELS),
  channelChosen: bool,
  failed: nullable(oneOf(["check", "download"] as const)),
  refusal: nullable(oneOf(UPDATE_REFUSALS)),
  archNote: nullable(oneOf(["rosetta", "windows-arm"] as const)),
});

const updateCalls = {
  "update.status": { req: obj({}), res: {} as UpdateStatus },
  "update.check": { req: obj({}), res: {} as UpdateStatus },
  /** Downloads the offered update (when `updates.auto` is off). */
  "update.download": { req: obj({}), res: {} as UpdateStatus },
  "update.restart": { req: obj({}), res: {} as { restarting: boolean } },
  /** Opens the download page in the browser (`manual` mode, the arch note). */
  "update.openDownloadPage": { req: obj({}), res: {} as { opened: boolean } },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * The page width a document may keep for itself (preferences design §5.8;
 * `doc_view.width`'s CHECK), the same four as `lib/prefs` (a test pins
 * them equal). `null` means it follows the app default.
 */
export const DOC_VIEW_WIDTHS = ["narrow", "standard", "wide", "full"] as const;
export type DocViewWidth = (typeof DOC_VIEW_WIDTHS)[number];

/**
 * Per-document view (P2.9c-2, preferences design §5.2, §5.8): the
 * `doc_view` row's width. A read is any window's (the shell reads it
 * before the editor mounts and claims the document), metered by the
 * window's budget; a write is the holder's, like `doc.append`.
 */
const docViewCalls = {
  /** The document's own width, or null. */
  "view.get": { req: docId, res: {} as { width: DocViewWidth | null } },
  /** Sets the document's own width; `null` removes it (§5.8 "Reset"). */
  "view.setWidth": {
    req: obj({ docId: uuid, width: nullable(oneOf(DOC_VIEW_WIDTHS)) }),
    res: null,
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * Settings › Page's "N documents have their own width. [Reset them]"
 * (preferences design §4.6, §5.8). The Settings window only. Main keeps
 * the widths a reset removed, so Undo sends no rows back; after either,
 * main tells every document window (`view.widthsChanged`).
 */
const docWidthSettingsCalls = {
  "view.widthCount": { req: obj({}), res: {} as { count: number } },
  /** Every document follows the default again; `count` were reset. */
  "view.resetWidths": { req: obj({}), res: {} as { count: number } },
  /** Puts back what the last reset removed; `count` were restored. */
  "view.undoResetWidths": { req: obj({}), res: {} as { count: number } },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * The readable backup folder (P2.9b follow-up; plan §3.2, UX §7 Storage).
 * Main owns the path: the picker is main's own native dialog, and no
 * call carries a path either way except the display path in the status.
 */
const backupFolderCalls = {
  /**
   * Main's native folder picker; the folder is checked (absolute, not a
   * root, not the library or a folder around it) before it is kept, and a
   * pass into it starts at once. `problem` says why a pick was refused.
   */
  "backup.chooseFolder": {
    req: obj({}),
    res: {} as { changed: boolean; problem: "library" | "root" | null },
  },
  /** Shows the backup folder in the file manager. */
  "backup.showFolder": { req: obj({}), res: {} as { opened: boolean } },
  /**
   * Restore from backup… (UX §5.5 "Two meanings of restore"): main's
   * native file picker, opening at the backup folder, then each picked
   * `.tinydoc` read and checked in main, decoded in the backup thread and
   * imported through the import guard. A document the library already
   * has is left as it is. Never a single document's Restore This Version.
   */
  "backup.restore": {
    req: obj({}),
    res: {} as { picked: false } | ({ picked: true } & RestoreReport),
  },
  /**
   * Export all… (UX §5.4): main's native folder picker, then every
   * document into a new "TinyDocy Export 15 Nov" folder inside the pick,
   * in the background. `started` is false when the picker was cancelled,
   * the pick was refused (`problem`) or an export is already running.
   */
  "backup.exportAll": {
    req: obj({}),
    res: {} as { started: boolean; problem: "library" | "root" | null },
  },
  /** The running or last export's progress and result. */
  "backup.exportStatus": { req: obj({}), res: {} as ExportStatus },
  /** Stops the running export between documents; written files stay. */
  "backup.exportCancel": { req: obj({}), res: null },
  /** Shows the last export's folder in the file manager. */
  "backup.showExport": { req: obj({}), res: {} as { opened: boolean } },
  /**
   * "Move to Deleted": the files the brake held (documents gone from the
   * library while many went at once) move to `Deleted/` now.
   */
  "backup.releaseHeld": { req: obj({}), res: {} as { started: boolean } },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * App health for the readable backup folder (plan §5.5 "Backups failing",
 * UX §5.1): what a document window's sidebar footer and popover show.
 * Null while backups are fine.
 */
export type BackupHealth = {
  /** The backup folder, for display only (`~` for the home folder). */
  folder: string;
  /** When the folder was last brought up to date (epoch ms), or null. */
  lastBackup: number | null;
  problem: BackupProblem;
};

const BACKUP_PROBLEMS = [
  "permission",
  "disk_full",
  "missing",
  "unsafe",
  "unavailable",
] as const satisfies readonly BackupProblem[];

const healthCalls = {
  /** The backups' health now (a window asks once, then follows the event). */
  "app.backupHealth": { req: obj({}), res: null as BackupHealth | null },
  /**
   * Show in Finder for a document (UX §5.6): main reveals its readable
   * backup file, mirroring it first when it has none yet. `no_file`: there
   * is none and backups are failing (main showed the sheet); `failed`:
   * the folder is fine but this file couldn't be written; `gone`: no such
   * document. Main finds the path itself; none crosses IPC.
   */
  "backup.revealDoc": {
    req: obj({ docId: uuid }),
    res: {} as { outcome: "shown" | "no_file" | "failed" | "gone" },
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * File › Export All… in a document window (UX §5.4): main started it from
 * the menu and sends `app.exportProgress` to that window, whose pill
 * offers Cancel, then Show in Finder. No path crosses either way.
 */
const exportWindowCalls = {
  /** A pill main kept for this window (see the `app.notice` event); taken once. */
  "app.takeNotice": {
    req: obj({}),
    res: null as { message: string; done: boolean } | null,
  },
  "app.exportCancel": { req: obj({}), res: null },
  "app.showExport": { req: obj({}), res: {} as { opened: boolean } },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * What the Settings window may call: it holds no document, so no `doc.*`,
 * `index.*` or window-chrome channel (main refuses the rest, `ipc.ts`).
 */
export const SETTINGS_WINDOW_CHANNELS: readonly string[] = [
  "app.hello",
  "shell.openLink",
  // Only `{ target: "library" }` reveals anything here: the Settings
  // window exports nothing, so it holds no export token.
  "shell.reveal",
  ...Object.keys(settingsCalls),
  ...Object.keys(updateCalls),
  ...Object.keys(docWidthSettingsCalls),
  // Settings › General › Your name (P4.0).
  "identity.get",
  "identity.set",
  ...Object.keys(backupFolderCalls),
];

const SETTINGS_ONLY = new Set<string>(SETTINGS_WINDOW_CHANNELS);

/** Which kind of app window sent a call. */
export type SenderKind = "document" | "settings" | "consent";

/** Calls only the Settings window makes (#216 review). */
const SETTINGS_WINDOW_ONLY = new Set<string>([
  "backup.status",
  "backup.now",
  "backup.showSnapshots",
  "app.about",
  // The update feed: a document window only restarts (its pill).
  "update.status",
  "update.check",
  "update.download",
  "update.openDownloadPage",
  "app.whatsNew",
  ...Object.keys(docWidthSettingsCalls),
  ...Object.keys(backupFolderCalls),
]);

/** May this kind of window use this channel? (main's sender check) */
export function channelAllowed(kind: SenderKind, channel: string): boolean {
  if (kind === "consent") return CONSENT_ONLY.has(channel);
  if (channel.startsWith("consent.")) return false;
  if (kind === "settings") return SETTINGS_ONLY.has(channel);
  return !SETTINGS_WINDOW_ONLY.has(channel);
}

/**
 * The sender check with the request in hand: a document window may hand
 * main its theme (`appearance`, `components/desktop/appearance-sync.ts`)
 * but no other preference. Runs before the guard, so `raw` is untrusted.
 */
export function senderMayCall(
  kind: SenderKind,
  channel: string,
  raw: unknown,
): boolean {
  if (!channelAllowed(kind, channel)) return false;
  if (kind === "document" && channel === "prefs.set") {
    if (typeof raw !== "object" || raw === null) return false;
    return Object.keys(raw).every((key) => key === "appearance");
  }
  return true;
}

/** Why main left a picked file out of an import job. */
export type ImportRefusal = "unsupported" | "too_large" | "unreadable";

/** One file of an import job, as the renderer sees it: never a path on disk. */
export type ImportJobFile = {
  index: number;
  /** The base name only (the title of last resort). */
  name: string;
  /**
   * The file's path inside what was chosen, `/`-separated (IM1's manifest
   * path): the base name for picked files, `Notes/a.md` inside a folder.
   */
  path: string;
  size: number;
  /** The file's modification time (epoch ms). */
  modifiedAt: number | null;
  refused: ImportRefusal | null;
};

export type ImportJob = {
  jobId: string;
  /** The chosen folder's name (IM2); null for picked files. */
  label: string | null;
  /** Files the choice holds; more than `files` when a folder is too large. */
  total: number;
  /** The folder walk stopped at a bound: it holds at least `total`. */
  totalAtLeast: boolean;
  /** `obsidian` when the chosen folder is a vault (`.obsidian/`). */
  sourceApp: "file" | "obsidian";
  files: ImportJobFile[];
};

/** A live document an earlier import made from a file with this hash. */
export type ImportSourceMatch = {
  hash: string;
  docId: string;
  title: string;
  importedAt: number | null;
};

/**
 * File operations (P2.8b; architecture §7 "No path from the renderer,
 * ever"). Paths stay in main: a dialog or Open With makes a job, the
 * renderer reads and commits its files by index, and an export answers
 * with an opaque token that `shell.reveal` accepts.
 */
const fileCalls = {
  /** The native open dialog (`.md`, `.markdown`, `.txt`, `.tinydoc`); null when cancelled. */
  "dialog.import": {
    /** `folder`: File › Import Folder… (IM2; Windows and Linux). */
    req: obj({ folder: opt(bool) }),
    res: null as ImportJob | null,
  },
  /** Import jobs main made for this window from files opened with the app; taken once. */
  "import.offered": { req: empty, res: null as unknown as ImportJob[] },
  /** A file of this window's job; re-checked (regular file, size) at read time. */
  "import.read": {
    req: obj({ jobId: uuid, index: int(0, MAX_IMPORT_FILES - 1) }),
    res: null as unknown as Uint8Array,
  },
  /**
   * Stores a converted file as a new document, once per file. A
   * `.tinydoc` whose lineage a live document has asks first (plan §5.3):
   * `existing` means "Open Current", `cancelled` that nothing was done.
   */
  "import.commit": {
    req: obj({
      jobId: uuid,
      index: int(0, MAX_IMPORT_FILES - 1),
      title: str(MAX_TITLE_LENGTH),
      state: bytes(MAX_IMPORT_STATE_BYTES),
      schema: int(0, MAX_DOC_SCHEMA),
      lineage: nullable(uuid),
      tags: arr(str(MAX_NAME_LENGTH), MAX_IMPORT_TAGS),
      createdAt: nullable(int()),
      modifiedAt: nullable(int()),
      /** A `.tinydoc` header's own save time, for the backup question. */
      savedAt: nullable(int()),
      folderId: nullable(safeId),
      /** The file's path inside the import (IM1, for LK5). */
      sourcePath: nullable(str(MAX_IMPORT_PATH_LENGTH)),
      /** SHA-256 of the file's bytes, for duplicate skip (IM1). */
      sourceHash: nullable(hex64),
      /** A zip's own vault (IM2); main knows a chosen folder's itself. */
      sourceApp: nullable(oneOf(["file", "obsidian"] as const)),
    }),
    res: null as unknown as {
      outcome: "imported" | "existing" | "cancelled";
      id: string | null;
    },
  },
  /**
   * IM1's duplicate skip (onboarding §4.3): live documents imported from
   * files with these SHA-256 hashes, the newest per hash.
   */
  "import.findSources": {
    req: obj({ hashes: arr(hex64, MAX_IMPORT_FILES) }),
    res: null as unknown as ImportSourceMatch[],
  },
  /** Days with a daily copy of the library (`YYYY-MM-DD`, newest first). */
  "restore.listDays": { req: empty, res: null as unknown as string[] },
  /** One document's state in a day's copy, opened read-only. */
  "restore.readDay": {
    req: obj({ date: isoDate, docId: safeId }),
    res: null as unknown as Uint8Array,
  },
  /**
   * The native save dialog with a suggested name, then writes `data`
   * there (temp file, then rename). `token` is for `shell.reveal`. For a
   * `.tinydoc`, `data` is the document's fresh state and main wraps it in
   * the `TINYDOC2` header with the stored lineage and schema of `docId`.
   */
  "dialog.export": {
    req: exportRequest,
    res: null as unknown as
      | {
          saved: false;
          /** Over `MAX_EXPORT_TOTAL_BYTES`: nothing was read or written. */
          tooLarge?: ExportTooLarge;
        }
      | {
          saved: true;
          name: string;
          token: string;
          /** `asset:` images the library no longer has, left out (P2.8+). */
          missingImages: number;
        },
  },
  /**
   * Send a Copy › Share… (P2.8+; details spec §8.1), macOS only: `data` is
   * the document as a web page (`asset:` refs kept); main inlines the
   * images, writes it to a temp folder and opens the macOS Share menu
   * with it. `shown: false` elsewhere, or when the menu can't open.
   */
  "share.file": {
    req: obj({
      name: str(MAX_FILE_NAME_LENGTH),
      data: bytes(MAX_EXPORT_BYTES),
    }),
    res: null as unknown as {
      shown: boolean;
      /** `asset:` images the library no longer has, left out. */
      missingImages: number;
      tooLarge?: ExportTooLarge;
    },
  },
  /**
   * Show in Finder / File Explorer / Files: the library folder, or a file
   * this window exported (by its token). Exactly one of the two.
   */
  "shell.reveal": {
    req: guardRevealTarget,
    res: null as unknown as { shown: boolean },
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;
/** One `links` row from the derive queue (offline revision §4.3 step 2). */
const derivedLink = obj({
  ord: int(0, MAX_DERIVED_ROWS - 1),
  src_toc_id: str(MAX_DERIVED_TEXT),
  target_key: hex32,
  target_toc_id: str(MAX_DERIVED_TEXT),
  text: str(MAX_DERIVED_TEXT),
  context: str(MAX_DERIVED_CONTEXT),
});

/** One `doc_headings` row from the derive queue (§4.3 step 2). */
const derivedHeading = obj({
  ord: int(0, MAX_DERIVED_ROWS - 1),
  toc_id: str(MAX_DERIVED_TEXT),
  level: int(1, 6),
  text: str(MAX_DERIVED_TEXT),
});

/**
 * `derive.put`'s rows. The guard caps the shape; the storage worker strips
 * C0, C1 and bidi controls, checks `ord` order and hashes the rows itself
 * (`engine/derive.ts` `checkDerivedRows`), so nothing the renderer sends
 * is stored unchecked.
 */
const derivedRows = obj({
  links: arr(derivedLink, MAX_DERIVED_ROWS),
  headings: arr(derivedHeading, MAX_DERIVED_ROWS),
  title: str(MAX_TITLE_LENGTH),
  snippet: str(MAX_SNIPPET_LENGTH),
});

/** The derive queue's next document (storage `nextDerive`). */
export type DeriveJobResult = {
  docId: string;
  atSeq: number;
  snapshot: Uint8Array | null;
  updates: Uint8Array[];
} | null;

/** How an image a renderer stores arrived (`blobs.origin`): import and fetch are main's. */
export const ASSET_RENDERER_ORIGINS = ["insert", "migration"] as const;

/**
 * The image store (P2.6b; image store spec §3.2). Main checks the window
 * holds `docId` (put, recount); the guard caps the size and allows only the
 * four stored types; the worker sniffs the magic bytes and recomputes the
 * SHA-256, refusing a mismatch with the renderer's `hex` (`invalid_image`).
 * Bytes are read back through `app://tinydocy/_asset/<hex>`, never IPC.
 */
const assetCalls = {
  /** Stores an image durably; insert the node only after it answers. */
  "asset.put": {
    req: obj({
      docId: uuid,
      bytes: bytes(MAX_ASSET_BYTES),
      mime: oneOf(ASSET_MIME_TYPES),
      hex: hex64,
      origin: oneOf(ASSET_RENDERER_ORIGINS),
    }),
    res: {} as { hex: string },
  },
  /** Which of `hexes` are stored with their bytes, in the order given. */
  "asset.has": {
    req: obj({ hexes: arr(hex64, MAX_ASSET_HASHES) }),
    res: [] as string[],
  },
  /** The document's full set of referenced images, at compaction and close. */
  "asset.recount": {
    req: obj({ docId: uuid, hexes: arr(hex64, MAX_ASSET_HASHES) }),
    res: null,
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * Remote images (OF2 follow-up; UX §5.3 "Remote images blocked"). Main
 * checks the window holds `docId` for each. The consent lives in
 * `doc_view.remote_images` (per document, never a setting: UX §7); a Load
 * of one image lasts for the window's page. Bytes never cross IPC: the page
 * draws `app://tinydocy/_remote/<token>/<src>`, which main serves only
 * to that window, after the same checks (`remote-image-route.ts`).
 */
const remoteImageCalls = {
  /**
   * The document's "Load Images" consent, read when it opens, and this
   * window's token for the document's `/_remote/` paths (random, never
   * stored; a page reset forgets it).
   */
  "remoteImages.get": {
    req: docId,
    res: {} as { on: boolean; token: string },
  },
  /** Load Images (on), remembered for this document. */
  "remoteImages.set": { req: obj({ docId: uuid, on: bool }), res: null },
  /**
   * Load on one image: main may fetch `src` for this window's page.
   * `invalid_argument` when main would never fetch it (not `http(s)`,
   * credentials, a local name or a non-global address literal).
   */
  "remoteImages.allowOne": {
    req: obj({ docId: uuid, src: str(MAX_LINK_LENGTH) }),
    res: null,
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/** Your name and colour as collaborators see them (P4.0, F2). */
export type IdentityValue = { name: string; color: string };

/**
 * `meta('identity')` (P4.0; preferences design §5.12). `get` answers null
 * until the first share, join or Settings change moves the identity there
 * (until then the renderer keeps `tinydocy-user`, D-A8). `set` is checked
 * by main with the F2 rules (`lib/user-identity.ts`): a name that cleans to
 * nothing or runs past 32 graphemes, or a colour outside the palette, is
 * `invalid_argument`, and nothing is stored.
 */
const identityCalls = {
  "identity.get": { req: empty, res: null as IdentityValue | null },
  "identity.set": {
    req: obj({
      name: str(MAX_IDENTITY_NAME_LENGTH),
      color: str(MAX_IDENTITY_COLOR_LENGTH),
    }),
    res: {} as IdentityValue,
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/** One saved version of a document, without its state (P4.8). */
export type DocVersionRow = {
  id: number;
  createdAt: number;
  kind: "auto" | "labelled" | "pre_wipe";
  label: string | null;
  sizeBytes: number;
};

/**
 * Version history (P4.8; details spec §7). Versions are built and pruned by
 * the worker from the stored state; a renderer may list and read any
 * document's (like the daily snapshots) and save one, within its library
 * budget. `pre_wipe` versions are main's alone. Restoring is the
 * renderer's: a forward edit through the editor.
 */
const versionCalls = {
  "versions.list": { req: docId, res: [] as DocVersionRow[] },
  "versions.read": {
    req: obj({ docId: uuid, id: int(1) }),
    res: null as unknown as Uint8Array,
  },
  /**
   * Saves the stored state as a version: `labelled` with a name, or `auto`
   * (before a restore). An automatic one equal to the newest version is
   * not stored again: that version's id comes back.
   */
  "versions.save": {
    req: obj({
      docId: uuid,
      kind: oneOf(["auto", "labelled"] as const),
      label: opt(str(MAX_VERSION_LABEL)),
    }),
    res: {} as { id: number },
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/**
 * Onboarding (OB1, onboarding design §1.1, §1.3): the Playground's
 * document and the first-run sheet. Main makes the Playground's row the
 * first time it is asked; the renderer writes its content.
 */
const onboardingCalls = {
  /**
   * `firstRun` is true until the welcome sheet is answered, and never for a
   * library that already has documents. `playgroundId` is null when the
   * library can't be written (read-only, too new).
   */
  "onboarding.state": {
    req: obj({}),
    res: {} as {
      firstRun: boolean;
      playgroundId: string | null;
      /** The release the What's New pill names ("1.4"), or null (OB3). */
      whatsNew: string | null;
    },
  },
  /** The welcome sheet was answered (either button, or Esc). */
  "onboarding.done": { req: obj({}), res: null },
  /** The What's New pill showed: this version is seen (OB3). */
  "onboarding.whatsNewShown": { req: obj({}), res: null },
  /** The pill's [What's New]: opens Help › What's New (OB3). */
  "onboarding.openWhatsNew": { req: obj({}), res: null },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/** What a document window connects a live document with (P4.4a). */
export type ShareConnectionValue = {
  server: string;
  documentName: string;
  role: "edit" | "view";
  token: string;
};

/** A document's share as the window sees it: never a secret. */
export type ShareStateValue = {
  shareId: string;
  role: "edit" | "view";
  owner: boolean;
  /** `joining`: joined, but no content arrived yet (it may not seed). */
  status:
    | "pending"
    | "joining"
    | "live"
    | "paused"
    | "view_only"
    | "ended"
    | "removed";
  statusReason: string | null;
} | null;

/**
 * The images a share would upload (P4.4d pre-check; image store spec §5.1,
 * §7): counted from the document's referenced set, sized from the store,
 * against the server's limits (`/api/info`).
 */
export type ConsentImages = {
  count: number;
  /** Bytes of the referenced images present on this computer. */
  bytes: number;
  /** Referenced images this computer doesn't have (shared without them). */
  missing: number;
  /** Images over the server's one-image cap. */
  overLimit: number;
  /** `HOCUS_ASSETS`: anything but `on` takes no new images. */
  mode: "on" | "readonly" | "off";
  maxAssetBytes: number;
  maxShareAssetBytes: number;
  maxShareAssets: number;
};

/** What the consent window shows (details spec §8.2, plan §5.4). */
export type ConsentDetails = {
  title: string;
  /** The document's stored size and its images', against the server's cap. */
  docBytes: number;
  imageBytes: number;
  maxDocBytes: number;
  /** Open and resolved threads, which go live with it (comments §6.4). */
  comments: number;
  /** No `meta('identity')` yet: the window asks for a name. */
  needsName: boolean;
  /** The name the window starts from (this computer's own, until moved). */
  name: string;
  /** Linux without a keyring stores link secrets in plain text. */
  protection: "os_keychain" | "plain_text";
  /** The pre-check (P4.4d); null when the window sent no image refs. */
  images: ConsentImages | null;
};

/** How one share image upload run went (`share.syncAssets`, P4.4d). */
export type ShareAssetUploadValue = {
  /** Images the server lacked when this run asked. */
  total: number;
  uploaded: number;
  /** Referenced images this computer doesn't have. */
  missingLocal: number;
  /** Why the run stopped early, or null. */
  refused:
    | "asset_quota"
    | "assets_disabled"
    | "asset_refused"
    | "sharing_stopped"
    | "forbidden"
    | "rate_limited"
    | "offline"
    | "server_error"
    | null;
};

/** One image a joiner asked main to fetch (`share.fetchAssets`, P4.4d). */
export type ShareAssetFetchValue = {
  hex: string;
  outcome:
    | "stored"
    | "not_uploaded"
    | "removed"
    | "ended"
    | "offline"
    | "rate_limited"
    | "invalid"
    | "unshared";
};

const shareDoc = obj({ docId: uuid });

/**
 * Sharing (P4.4a; plan §5.4, details spec §8.2). Document windows only, and
 * every call naming a document needs the window to hold it (main's
 * registry). Off (`shares_off`) in test builds unless main runs with
 * `TINYDOCY_SHARING=1`, and in release builds with `TINYDOCY_SHARING=0`.
 * Owner secrets never cross; `share.start` and `share.connection` give the
 * holder its connection token, `share.links` the links it copies.
 */
const shareCalls = {
  /**
   * Main's sharing switch, with no request to the server: `shares` is the
   * server's switch as it last answered a Share, true before it has.
   */
  "share.info": {
    req: empty,
    res: {} as {
      enabled: boolean;
      shares: boolean;
      protection: "os_keychain" | "plain_text";
    },
  },
  /**
   * Opens the consent window over this one; on Share, moves the identity
   * into `meta('identity')` if it isn't there, then creates the pending
   * share. `started: false` when the person cancelled.
   */
  "share.start": {
    req: obj({
      docId: uuid,
      /** This window's own identity (`tinydocy-user`), moved on first share. */
      identity: opt(
        obj({
          name: str(MAX_IDENTITY_NAME_LENGTH),
          color: str(MAX_IDENTITY_COLOR_LENGTH),
        }),
      ),
      /** The document's referenced images, for the pre-check (P4.4d). */
      hexes: opt(arr(hex64, MAX_ASSET_HASHES)),
    }),
    res: {} as { started: boolean; connection: ShareConnectionValue | null },
  },
  /** Waits for the server's commit after the upload; then the link exists. */
  "share.commit": { req: shareDoc, res: {} as { shareId: string } },
  "share.cancel": { req: shareDoc, res: null },
  "share.state": { req: shareDoc, res: null as ShareStateValue },
  "share.links": {
    req: shareDoc,
    res: [] as { role: "edit" | "view"; url: string }[],
  },
  "share.connection": { req: shareDoc, res: {} as ShareConnectionValue },
  /** New secrets and a new share, pending until the window uploads and commits it. */
  "share.reset": { req: shareDoc, res: {} as ShareConnectionValue },
  "share.viewOnly": { req: shareDoc, res: null },
  "share.stop": { req: shareDoc, res: null },
  "share.stopSyncing": { req: shareDoc, res: null },
  /**
   * Open Link… (P4.5): a pasted share link or `tinydocy://` link. Main
   * parses it, confirms with the person, joins, and answers the document
   * to open (an existing one for a share the library already has).
   */
  "share.join": {
    req: obj({ url: str(MAX_LINK_LENGTH) }),
    res: {} as { docId: string },
  },
  /**
   * Fork on downgrade (P4.4c): the document's offline edits, which a
   * view-only share won't take, become a Local copy. Answers its id.
   */
  "share.fork": { req: shareDoc, res: {} as { id: string } },
  /**
   * What the window's sync driver persists (P4.4b): the storage engine
   * checks the status and reason pair; only a live share's row changes.
   */
  "share.setStatus": {
    req: obj({
      docId: uuid,
      status: oneOf([
        "live",
        "paused",
        "view_only",
        "ended",
        "removed",
      ] as const),
      statusReason: nullable(str(32)),
    }),
    res: null,
  },
  // ── Images in live documents (P4.4d; image store spec §5) ──────────────
  /**
   * Uploads what the share lacks of `hexes` (the document's full
   * referenced set): before a pending share's document upload, and on
   * every reconcile while live. Main asks the server, PUTs two at a time
   * with its token and sends `share.assetProgress`; an edit share only.
   */
  "share.syncAssets": {
    req: obj({
      docId: uuid,
      hexes: arr(hex64, MAX_ASSET_HASHES),
      /** Ask the server about every image, confirmed or not (each sync). */
      recheck: opt(bool),
    }),
    res: {} as ShareAssetUploadValue,
  },
  /**
   * A joiner's missing images: main fetches each with the share's token,
   * two at a time, verifies and stores it; one outcome per hash.
   */
  "share.fetchAssets": {
    req: obj({ docId: uuid, hexes: arr(hex64, MAX_SHARE_FETCH_HASHES) }),
    res: [] as ShareAssetFetchValue[],
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/** The consent window's own calls: it holds no document (`SenderKind` `consent`). */
const consentCalls = {
  "consent.info": { req: empty, res: {} as ConsentDetails },
  /** Share or Cancel. A name, when the window asked for one. */
  "consent.answer": {
    req: obj({ accept: bool, name: opt(str(MAX_IDENTITY_NAME_LENGTH)) }),
    res: null,
  },
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

/** What the consent window may call (and nothing else may call `consent.*`). */
export const CONSENT_WINDOW_CHANNELS: readonly string[] = [
  "app.hello",
  // Its theme and zoom (`installAppearanceSync`): a read, nothing more.
  "prefs.get",
  // The terms of use link.
  "shell.openLink",
  ...Object.keys(consentCalls),
];

const CONSENT_ONLY = new Set<string>(CONSENT_WINDOW_CHANNELS);

/** renderer → main (`ipcRenderer.invoke`). `res` documents the result type. */
export const calls = {
  /** First call from every window: build check, and which document it is for. */
  "app.hello": {
    req: obj({ build: str(MAX_BUILD_ID_LENGTH) }),
    res: {} as { docId: string | null; appFocused: boolean },
  },
  /** Reply to `app.flushRequested` once every batch is acked. */
  "app.flushed": {
    req: obj({ requestId: int(1) }),
    res: null,
  },
  /** Load and claim (registry). Another window holding it: `already_open`, and main focuses that window. */
  "doc.open": {
    req: docId,
    res: {} as {
      snapshot: Uint8Array | null;
      updates: Uint8Array[];
      maxSeq: number;
      schema: number;
      /** In the Trash when loaded (#480): read-only before the lists load. */
      trashed: boolean;
    },
  },
  "doc.append": {
    req: obj({ docId: uuid, record: appendRecord }),
    res: 0 as number,
  },
  "doc.compact": {
    req: obj({ docId: uuid, state: bytes(MAX_DOC_BYTES), upToSeq: int() }),
    res: {} as { foreign: null },
  },
  "doc.close": { req: docId, res: null },
  /** Resolves after every request this window sent before it is durable. */
  "doc.flush": { req: obj({}), res: null },
  /**
   * The document's frozen lineage, which keys this device's comment author
   * id in it (comments §6.1, SEC-002), and its stored share, if any: the
   * comment role while the live state loads or sharing is off in main
   * (`view` for a view link or a share turned view-only). Only the window
   * holding it.
   */
  "doc.lineage": {
    req: docId,
    res: {} as {
      lineage: string;
      share: { role: "edit" | "view"; owner: boolean } | null;
    },
  },
  /**
   * Opens an `https` link in the system browser (N2). Main accepts it from
   * the app's top frame only and rate-limits it; `window.open` itself is
   * always denied, so an embed can never open a tab.
   */
  "shell.openLink": {
    req: obj({ url: str(MAX_LINK_LENGTH) }),
    res: {} as { opened: boolean },
  },
  /**
   * Opens a document in its own window (the library's "Open in New
   * Window"): focuses the window that holds it, else opens one for it.
   * Main rate-limits it per window.
   */
  "app.openWindow": {
    req: docId,
    res: {} as { opened: boolean },
  },
  ...libraryCalls,
  ...windowCalls,
  ...settingsCalls,
  ...docViewCalls,
  ...docWidthSettingsCalls,
  ...fileCalls,
  ...updateCalls,
  /**
   * The derive queue's next stale document (LK4a, offline revision §4.3):
   * one no window holds and not in `skip` (the queue's failures). Main
   * remembers the id for this window, so its `derive.put` is authorised.
   */
  "derive.next": {
    req: obj({ skip: arr(safeId, MAX_DERIVE_SKIP) }),
    res: null as DeriveJobResult,
  },
  /**
   * Derived rows for a document main handed this window in `derive.next`,
   * or one it holds open (SEC-003); anything else is `forbidden` and
   * logged. `stale` when an append landed after `atSeq`.
   */
  "derive.put": {
    req: obj({ docId: safeId, atSeq: int(), rows: derivedRows }),
    res: "ok" as "ok" | "stale" | "gone",
  },
  /**
   * This window's derive queue stopped (its worker failed to start, threw,
   * halted or the library refuses writes): another window may take the
   * queue at once instead of after `DERIVE_LEASE_IDLE_MS`.
   */
  "derive.release": { req: obj({}), res: null },
  /**
   * The document this window now shows (the shell switched to it), or
   * `null` for a list. Main reopens it after a reload or a renderer crash
   * instead of the one it opened the window for. Only a document the
   * window holds.
   */
  "app.showDocument": { req: obj({ docId: nullable(uuid) }), res: null },
  /**
   * Renames a document through the window that holds it (G4): main sends
   * that window `doc.renameRequested` and answers with its reply, without
   * bringing it forward. `forwarded: false` when no other window holds it,
   * so the caller renames through its own session; `late: true` when the
   * holder hasn't answered in 5 s (it may still be applying it).
   */
  "doc.rename": {
    req: obj({ docId: uuid, title: str(MAX_TITLE_LENGTH) }),
    res: {} as { forwarded: boolean; late?: boolean },
  },
  /** The holder's answer to `doc.renameRequested`. */
  "doc.renamed": {
    req: obj({
      requestId: int(1),
      ok: bool,
      code: opt(str(MAX_ERROR_CODE_LENGTH)),
    }),
    res: null,
  },
  ...assetCalls,
  ...remoteImageCalls,
  ...identityCalls,
  ...versionCalls,
  ...backupFolderCalls,
  ...onboardingCalls,
  ...shareCalls,
  ...consentCalls,
  ...healthCalls,
  ...exportWindowCalls,
} as const satisfies Record<string, { req: Guard<unknown>; res: unknown }>;

export type CallChannel = keyof typeof calls;
export type CallArgs<C extends CallChannel> = Infer<(typeof calls)[C]["req"]>;
export type CallResult<C extends CallChannel> = (typeof calls)[C]["res"];

export const CALL_CHANNELS = Object.keys(calls) as CallChannel[];

export function isCallChannel(value: unknown): value is CallChannel {
  return typeof value === "string" && Object.hasOwn(calls, value);
}

/** `DocStoreCalls` op → channel, for the renderer's `IpcDocStore`. */
export const DOC_STORE_CHANNELS = {
  load: "doc.open",
  append: "doc.append",
  compact: "doc.compact",
  close: "doc.close",
  flush: "doc.flush",
} as const satisfies Record<string, CallChannel>;

/** main → renderer (`webContents.send`). */
export const events = {
  /**
   * Flush every batcher now (compaction skipped), then answer with
   * `app.flushed`. Main waits at most 3 s on quit (architecture §6.3).
   */
  "app.flushRequested": obj({
    requestId: int(1),
    reason: oneOf(["quit", "close"] as const),
  }),
  /**
   * Library metadata changed at revs `fromRev`…`rev` (main merges a burst,
   * `index-fanout.ts`); the sidebar refetches unless it has them all.
   */
  "index.changed": obj({
    rev: int(),
    fromRev: int(),
    changes: arr(
      obj({ kind: oneOf(["doc", "folder", "tag"] as const), id: str(64) }),
      100_000,
    ),
  }),
  /** A native menu item for the focused window (P2.9a, UX §2.4). */
  "app.menuIntent": obj({ intent: oneOf(MENU_INTENTS) }),
  /** The window entered or left full screen (the traffic lights hide). */
  "app.windowState": obj({ fullScreen: bool }),
  /** Main's preferences changed (any window, or Settings): apply them. */
  "prefs.changed": obj({
    v: int(),
    appearance: oneOf(APPEARANCES),
    zoom: numberIn(ZOOM_LEVELS),
    settingsPane: oneOf(SETTINGS_PANES),
    updates: obj({ auto: bool, channel: nullable(oneOf(UPDATE_CHANNELS)) }),
  }),
  /** The open Settings window was asked for a pane ("Page settings…"). */
  "settings.pane": obj({ pane: oneOf(SETTINGS_PANES) }),
  /**
   * Files were opened with the app (Open With, a Dock drop, `argv`): the
   * window takes the jobs with `import.offered`. A nudge only, so a page
   * that isn't listening yet loses nothing; it takes them when it starts.
   */
  "import.requested": obj({}),
  /**
   * Whether any of the app's windows has focus (`app-focus.ts`): the
   * derive queue's duty cycle (offline revision §4.3).
   */
  "app.focusChanged": obj({ focused: bool }),
  /**
   * Another window asks this one, which holds `docId`, to rename it
   * through its session (`doc.rename`); answer with `doc.renamed`.
   */
  /**
   * A share this window holds stopped or was left (Trash prompts, P4.4c):
   * its sync driver re-reads the share and stops.
   */
  "share.stopped": obj({ docId: uuid }),
  /** A share's image upload moved on (P4.4d): the chip shows it. */
  "share.assetProgress": obj({
    docId: uuid,
    done: int(0, MAX_ASSET_HASHES),
    total: int(0, MAX_ASSET_HASHES),
  }),
  "doc.renameRequested": obj({
    requestId: int(1),
    docId: uuid,
    title: str(MAX_TITLE_LENGTH),
  }),
  /** The update status changed (P3.3): the Settings window redraws. */
  "update.changed": updateStatus,
  /**
   * An update finished downloading (P3.3, UX §5.7): the focused document
   * window shows the "ready" pill once per launch.
   */
  "update.ready": obj({ version: str(UPDATE_VERSION_LENGTH) }),
  /**
   * Settings › Page reset (or put back) every document's own width: drop
   * what the window remembers and read the shown document's again.
   */
  "view.widthsChanged": obj({}),
  /** The backups' health changed (null: fine again). */
  "app.backupHealthChanged": obj({
    health: nullable(
      obj({
        folder: str(4096),
        lastBackup: nullable(int()),
        problem: oneOf(BACKUP_PROBLEMS),
      }),
    ),
  }),
  /**
   * Backups are failing: this window shows the once-a-day pill (main
   * picks one window and remembers the day).
   */
  "app.backupsPill": obj({}),
  /**
   * Main has a pill for this window (the reinstall restore's result, UX
   * §5.1): a nudge only, so a page not listening yet loses nothing; it
   * takes the pill with `app.takeNotice` when it starts.
   */
  "app.notice": obj({}),
  /**
   * File › Export All… from this window: its progress, then its result
   * (UX §5.4 "determinate progress in the pill, then a summary").
   */
  "app.exportProgress": obj({
    running: bool,
    done: int(),
    total: int(),
    folder: nullable(str(4096)),
    result: nullable(
      obj({
        outcome: oneOf(["done", "cancelled", "failed"] as const),
        exported: int(),
        total: int(),
        markdownFailed: int(),
        failed: int(),
        skipped: int(),
        problem: nullable(oneOf(BACKUP_PROBLEMS)),
      }),
    ),
  }),
} as const satisfies Record<string, Guard<unknown>>;

export type EventChannel = keyof typeof events;
export type EventPayload<E extends EventChannel> = Infer<(typeof events)[E]>;

export const EVENT_CHANNELS = Object.keys(events) as EventChannel[];

/** What the preload puts on `window.tinydocy`. */
export interface TinydocyBridge {
  readonly build: string;
  /** The OS, for the window chrome (UX §2.1): the title bar differs per OS. */
  readonly platform: "darwin" | "win32" | "linux";
  invoke<C extends CallChannel>(
    channel: C,
    args: CallArgs<C>,
  ): Promise<IpcResult<CallResult<C>>>;
  /**
   * Subscribes to a main event. For `app.flushRequested` the listener may
   * return a promise: the preload answers `app.flushed` when every
   * listener's promise settles, or at once when there is no listener.
   */
  on<E extends EventChannel>(
    channel: E,
    listener: (payload: EventPayload<E>) => void | Promise<void>,
  ): () => void;
}

export type { ErrorCode, IpcResult };
