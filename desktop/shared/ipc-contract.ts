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
  MAX_FILE_NAME_LENGTH,
  MAX_IDENTITY_COLOR_LENGTH,
  MAX_IDENTITY_NAME_LENGTH,
  MAX_IMPORT_FILES,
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

const exportShape = obj({
  name: str(MAX_FILE_NAME_LENGTH),
  format: oneOf(["md", "tinydoc"] as const),
  data: bytes(MAX_EXPORT_BYTES),
  docId: opt(safeId),
});
const exportRequest = ((value: unknown) =>
  exportShape(value) &&
  (value.format === "md" || value.docId !== undefined)) as typeof exportShape;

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
 * synchronously); a renderer never picks a `kind` (templates) or a
 * `schema`. Rows it acts on may have any engine id ({@link safeId}): that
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
  // Settings › General › Your name (P4.0).
  "identity.get",
  "identity.set",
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

/** One file of an import job, as the renderer sees it: never a path. */
export type ImportJobFile = {
  index: number;
  /** The base name only (the title of last resort). */
  name: string;
  size: number;
  refused: ImportRefusal | null;
};

export type ImportJob = { jobId: string; files: ImportJobFile[] };

/**
 * File operations (P2.8b; architecture §7 "No path from the renderer,
 * ever"). Paths stay in main: a dialog or Open With makes a job, the
 * renderer reads and commits its files by index, and an export answers
 * with an opaque token that `shell.reveal` accepts.
 */
const fileCalls = {
  /** The native open dialog (`.md`, `.markdown`, `.txt`, `.tinydoc`); null when cancelled. */
  "dialog.import": { req: empty, res: null as ImportJob | null },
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
    }),
    res: null as unknown as {
      outcome: "imported" | "existing" | "cancelled";
      id: string | null;
    },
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
      | { saved: false }
      | { saved: true; name: string; token: string },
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
 * registry). Off unless main runs with `TINYDOCY_SHARING=1` (`shares_off`).
 * Owner secrets never cross; `share.start` and `share.connection` give the
 * holder its connection token, `share.links` the links it copies.
 */
const shareCalls = {
  "share.info": {
    req: empty,
    res: {} as {
      enabled: boolean;
      shares: boolean;
      maxDocBytes: number;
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
  ...fileCalls,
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
  ...identityCalls,
  ...shareCalls,
  ...consentCalls,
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
