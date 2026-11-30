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
 * ({@link LIBRARY_CHANNELS}). Later PRs add `dialog.*`, `prefs.*` and
 * `asset.*` here, each with its guard.
 */
import { RENDERER_ORIGINS } from "./doc-origins";
import type { ErrorCode, IpcResult } from "./errors";
import {
  arr,
  bool,
  bytes,
  type Guard,
  hex32,
  type Infer,
  int,
  nullable,
  obj,
  oneOf,
  opt,
  safeId,
  str,
  unique,
  uuid,
} from "./guard";
import {
  MAX_BATCH_BYTES,
  MAX_BUILD_ID_LENGTH,
  MAX_DERIVE_SKIP,
  MAX_DERIVED_CONTEXT,
  MAX_DERIVED_ROWS,
  MAX_DERIVED_TEXT,
  MAX_DOC_BYTES,
  MAX_DOC_SCHEMA,
  MAX_ERROR_CODE_LENGTH,
  MAX_LIBRARY_ITEMS,
  MAX_LINK_LENGTH,
  MAX_NAME_LENGTH,
  MAX_PLACE_LENGTH,
  MAX_QUERY_LENGTH,
  MAX_SNIPPET_IDS,
  MAX_SNIPPET_LENGTH,
  MAX_SORT_KEY_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_VIEW_COLUMN_LENGTH,
  MAX_VIEW_JSON_LENGTH,
} from "./limits";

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
 * One renderer append: an origin the renderer produces (SEC-011), and a
 * `schemaTo` only on a migration batch, the only kind `local-session`
 * gives one (`batcher.push("migration", …, schemaTo)`).
 */
const appendRecord = ((value: unknown) =>
  appendRecordShape(value) &&
  (value.schemaTo === undefined ||
    value.origin === "migration")) as typeof appendRecordShape;

const empty = obj({});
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
  /**
   * Whether any of the app's windows has focus (`app-focus.ts`): the
   * derive queue's duty cycle (offline revision §4.3).
   */
  "app.focusChanged": obj({ focused: bool }),
  /**
   * Another window asks this one, which holds `docId`, to rename it
   * through its session (`doc.rename`); answer with `doc.renamed`.
   */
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
