import type {
  afterLoadDocumentPayload,
  afterUnloadDocumentPayload,
  beforeHandleAwarenessPayload,
  beforeHandleMessagePayload,
  Extension,
  Hocuspocus,
  onChangePayload,
  onLoadDocumentPayload,
} from "@hocuspocus/server";
import { isTransactionOrigin } from "@hocuspocus/server";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";

import { COMMENTS_ROOT } from "@/lib/comments/model";
import {
  COMMENT_VALUE_SWEEP_ORIGIN,
  type CommentChanges,
  type CommentsMode,
  type CommentTally,
  emptyCommentChanges,
  findInvalidKeys,
  findOrphanKeys,
  noteCommentItem,
  tallyComments,
  trackComments,
  validateCommentChanges,
  watchCommentValues,
} from "@/lib/comments/validate";
import {
  isAllowedMarkKey,
  isAllowedNodeName,
  markNameFromKey,
} from "@/lib/schema-names";
import { logAbuseEvent } from "@/lib/security/abuse-log";
import { getPinnedClientIp } from "@/lib/security/client-ip";
import { watchWriters } from "@/lib/security/collected-plants";
import {
  isSystemDocumentId,
  isTabsDocumentId,
} from "@/lib/security/doc-id-validator";
import {
  allowedRootsFor,
  documentKindOf,
  type RootAllowlistMode,
} from "@/lib/security/doc-roots";
import {
  isNonElementContent,
  type RootSweep,
  sweepEditorRoot,
  watchEditorRoot,
} from "@/lib/security/editor-root-sweep";
import { guardrailRefusal } from "@/lib/security/guardrail-refusal";
import {
  decodeFrameHeader,
  HOCUS_MESSAGE_STATELESS,
  HOCUS_SYNC_MESSAGE_TYPES,
} from "@/lib/security/hocus-frame";
import {
  ClockRuns,
  checkMapEntries,
  collectPendingEntries,
  hasPendingEntries,
  type MapEntryCheck,
  noMapEntries,
  rewritePendingStructs,
} from "@/lib/security/map-entry-shape";
import { watchMapEntrySplits } from "@/lib/security/map-entry-split";
import { isOperatorContext } from "@/lib/security/operator-context";
import {
  trimPendingDeletes,
  watchPendingDeletes,
} from "@/lib/security/pending-deletes";
import { repairTabsArray } from "@/lib/security/tabs-doc-repair";
import {
  findConflictingOverlap,
  type OverlapConflict,
  pendingOverlapCuts,
  writtenRuns,
} from "@/lib/security/update-overlap";
import {
  createRootResolver,
  createTypeRootLookup,
  createUpdateLookup,
  forEachNewlyDeleted,
  hasRepeatedClientBlock,
  type UpdateDeleteSet,
} from "@/lib/security/update-roots";
import { isShareNamespace } from "@/lib/sharing/share-name";
import { SHARE_SCHEMA_FLOOR } from "@/lib/sharing/share-schema";
import { encodeOverlapHint } from "@/lib/sync/overlap-hint";
import {
  encodeSyncChecked,
  parseSyncCheck,
  SYNC_CHECK_MAX_PAYLOAD,
} from "@/lib/sync/sync-check";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

/** Close code for an update that would push a document past its cap. */
export const DOCUMENT_TOO_LARGE = {
  code: 4413,
  reason: "document_too_large",
} as const;

/**
 * Refusal for loading a document, and close for an update that adds
 * content, while every loaded document together holds more than
 * `HOCUS_MAX_LOADED_DOC_BYTES` (the server's memory budget). The clients
 * stop syncing that document and say the server is busy; reconnecting
 * would only be refused again, and a loop gets the address banned.
 */
export const SERVER_BUSY = { code: 4503, reason: "server_busy" } as const;

/** Close for an update naming a node or mark outside the schema allowlist. */
export const SCHEMA_REJECTED = {
  code: 4422,
  reason: "schema_rejected",
} as const;

/**
 * Close for a comment write over a cap (§7.3). An honest client can get
 * here (offline comments, many writers at the cap); it shows "Paused
 * (comments full)" and recovers by deleting comments and retrying.
 */
export const COMMENTS_FULL = { code: 4409, reason: "comments_full" } as const;

/**
 * Close for an update holding pending items that could land in `comments`
 * unchecked (§7.3). An honest client gets here only by racing its own
 * offline edits: it reconnects after a short backoff, and its next sync
 * step 2 carries the missing items with them.
 */
export const COMMENTS_UNRESOLVED = {
  code: 4425,
  reason: "comments_unresolved",
} as const;

/** Close for a connection over the comment rates (§7.4). */
export const COMMENT_RATE = { code: 4429, reason: "comment_rate" } as const;

/** Per-connection comment writes per minute (§7.4). */
export type CommentRates = {
  threadsPerMinute: number;
  messagesPerMinute: number;
};

const DEFAULT_COMMENT_RATES: CommentRates = {
  threadsPerMinute: 10,
  messagesPerMinute: 40,
};

const COMMENT_RATE_WINDOW_MS = 60_000;

/** Transaction origin of the load-time orphan cleanup. */
export const COMMENT_ORPHAN_ORIGIN = "comments-orphan-sweep";

/**
 * Close for an update rewriting clocks the server holds with another
 * placement or content (`update-overlap.ts`). Retryable, unlike
 * `schema_rejected`: an honest client hits it in a race with its own sync
 * step 2, and its retry diffs against the server's new state; or when
 * someone else wrote its next clocks first, and then the server tells it
 * where (`lib/sync/overlap-hint.ts`) so it re-issues them under a fresh
 * client id.
 */
export const UPDATE_OVERLAP = {
  code: 4423,
  reason: "update_overlap",
} as const;

const MAX_LOGGED_NAME_LENGTH = 40;

type DocumentGuardOptions = {
  /** Byte cap for a document's encoded state. */
  maxDocumentBytes: (documentName: string) => number;
  /** Tombstoned (deleted) documents: dropped from tab lists on repair. */
  isDeletedDocument?: (documentName: string) => boolean;
  /** Largest JSON-encoded awareness state relayed per client. */
  maxAwarenessStateBytes: number;
  /** Delay before repairing a tab list after a change (coalesces bursts). */
  tabsRepairDelayMs?: number;
  /** One `editor_root_swept` update line per document per window (default 1 min). */
  sweepLogWindowMs?: number;
  /** Clock for the sweep log window (tests). */
  now?: () => number;
  /** `HOCUS_ROOT_ALLOWLIST` (default `log`): see {@link RootAllowlistMode}. */
  rootAllowlist?: RootAllowlistMode;
  /** `HOCUS_COMMENTS` (default `off`): see {@link CommentsMode}. */
  comments?: CommentsMode;
  /** `HOCUS_COMMENT_*_PER_MINUTE` (defaults 10 and 40). */
  commentRates?: CommentRates;
  /**
   * `HOCUS_MAX_LOADED_DOC_BYTES`: the most encoded bytes (stored plus
   * pending, as the size cap counts them) every loaded document may hold
   * together. 0 or unset: no budget.
   */
  maxLoadedBytes?: number;
  /** A document's stored size before it loads, 0 without a row. */
  storedBytes?: (documentName: string) => number;
};

/**
 * The tab list and Playground load and grow past the memory budget: a fixed
 * few, each under its own cap, and refusing the tab list would stop the
 * whole app. Their bytes still count.
 */
function outsideMemoryBudget(documentName: string): boolean {
  return isSystemDocumentId(documentName) || isTabsDocumentId(documentName);
}

/** Logged when the post-apply backstop deletes or restores comment values. */
const REPAIR_EVENT = "comments_post_apply_repair";

/** Logged for an update writing to a root its document kind doesn't allow. */
const ROOT_REJECTED_EVENT = "ws_root_rejected";

/** A split map entry repaired after apply (see `map-entry-split.ts`). */
const MAP_ENTRY_SPLIT_EVENT = "map_entry_split_repaired";

/** A forged map entry released from pending, collected or dropped (#399). */
const MAP_ENTRY_COLLECT_EVENT = "map_entry_collected";

/** Pending structs an update rewrote with another placement, cut (#414). */
const OVERLAP_CUT_EVENT = "update_overlap_cut";

/** Pending deletes over clocks nobody has sent, trimmed (#413). */
const DELETES_TRIMMED_EVENT = "pending_deletes_trimmed";

/** A sync check left unanswered: over the rate, or malformed (#428). */
const SYNC_CHECK_REFUSED_EVENT = "ws_sync_check_refused";

/**
 * Sync checks answered per connection per minute. An honest session sends
 * one per sync: one per (re)connect, plus at most three when its re-send
 * goes unanswered (`overlap-verify.ts`).
 */
export const SYNC_CHECKS_PER_MINUTE = 20;

/** Sweeps of one document since its last logged line, not logged one by one. */
type SweepLogWindow = {
  since: number;
  sweeps: number;
  removed: number;
  types: Set<string>;
};

const SWEEP_LOG_WINDOW_MS = 60_000;

type SizeEstimate = { stored: number; pending: number };

const SYNC_STEP_1 = 0;
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;
/**
 * An encoded Yjs update with no structs and no deletions is `[0, 0]`. Such
 * an update passes before every check, which the frame sessions send behind
 * a sync check (`EMPTY_UPDATE` in `lib/sync/check-overtake.ts`, #464)
 * relies on; a unit test keeps the two in step.
 */
export const EMPTY_UPDATE_BYTES = 2;

/** A sync frame whose body cannot be decoded; it must never be applied. */
const MALFORMED = Symbol("malformed-sync-frame");

/**
 * A stateless frame's sync check (`lib/sync/sync-check.ts`): its nonce,
 * null for a malformed one, `false` for any other frame. A frame too long
 * to be one is never decoded here.
 */
function readSyncCheck(frame: Uint8Array): string | null | false {
  try {
    const { decoder, messageType } = decodeFrameHeader(frame);
    if (messageType !== HOCUS_MESSAGE_STATELESS) return false;
    // The payload's length prefix takes at most 2 bytes at this size.
    if (frame.byteLength - decoder.pos > SYNC_CHECK_MAX_PAYLOAD + 2)
      return false;
    return parseSyncCheck(decoding.readVarString(decoder));
  } catch {
    return false; // Hocuspocus handles it as it would anyway
  }
}

/**
 * The Yjs update carried by a Sync / SyncReply step 2 or update frame.
 * Null for frames that carry none (awareness, auth, step 1, stateless).
 * `MALFORMED` for a sync frame that does not decode. Decoded with lib0, as
 * Hocuspocus does, so padded varints and out-of-range lengths cannot make
 * the guard and the server disagree about what a frame contains.
 */
function readSyncUpdate(
  frame: Uint8Array,
): { syncType: number; payload: Uint8Array } | null | typeof MALFORMED {
  try {
    const { decoder, messageType } = decodeFrameHeader(frame);
    if (!HOCUS_SYNC_MESSAGE_TYPES.has(messageType)) return null;
    const syncType = decoding.readVarUint(decoder);
    if (syncType === SYNC_STEP_1) return null;
    if (syncType !== SYNC_STEP_2 && syncType !== SYNC_UPDATE) return MALFORMED;
    return { syncType, payload: decoding.readVarUint8Array(decoder) };
  } catch {
    return MALFORMED;
  }
}

/**
 * True when a Hocuspocus frame carries document content: a non-empty Sync
 * step 2 or update. Awareness, auth, step 1, stateless frames and the empty
 * step 2 every client sends when it connects do not grow the document, so
 * they never count toward its size (otherwise a document already over its
 * cap could not even be opened).
 */
export function isDocumentUpdateFrame(frame: Uint8Array): boolean {
  const update = readSyncUpdate(frame);
  return (
    update !== null &&
    update !== MALFORMED &&
    update.payload.byteLength > EMPTY_UPDATE_BYTES
  );
}

/**
 * True when applying `update` to `document` adds no new items: it only
 * deletes, or repeats what the document already has. Such an update cannot
 * grow content, so a document at its cap can still be trimmed. Only called
 * on the over-cap path, where the decode cost is acceptable.
 */
export function addsNoItems(update: Uint8Array, document: Y.Doc): boolean {
  try {
    const missing = Y.diffUpdate(update, Y.encodeStateVector(document));
    return Y.decodeUpdate(missing).structs.length === 0;
  } catch {
    return false;
  }
}

/**
 * Reported for an item that references its own client's clock at or after
 * its own: an origin, right origin or parent written later than the item.
 * No honest client can write one (everything an item points to existed
 * before it). Yjs's `getMissing` never checks same-client ids, so such an
 * item stays pending, `encodeStateAsUpdate` stores it, and the stored
 * document then throws on every load and every fresh client's sync.
 */
const FORWARD_REFERENCE_NAME = "#forward-reference";

/** Whether `item` points at its own client's clock at or after its own. */
export function referencesOwnFuture(item: Y.Item): boolean {
  const { client, clock } = item.id;
  const later = (id: unknown) =>
    id instanceof Y.ID && id.client === client && id.clock >= clock;
  return later(item.origin) || later(item.rightOrigin) || later(item.parent);
}

/** Reported for a map entry no honest client writes (`map-entry-shape.ts`). */
const FORGED_MAP_ENTRY_NAME = "#forged-map-entry";

/** Reported for content stored directly in the editor fragment. */
const ROOT_CONTENT_NAME = "#text";

/** What {@link inspectUpdate} found; each list is capped at `limit`. */
export type UpdateInspection = {
  /** Node and mark names outside the schema (or `#text` in the fragment). */
  names: string[];
  /**
   * Roots outside `allowedRoots` that the update inserts into or deletes
   * from; null when the root check itself failed (it runs apart from the
   * name and comment checks, so a failure there never refuses on its own:
   * the caller decides by its mode).
   */
  roots: string[] | null;
  /** With `comments`: the update's writes and deletions in `comments`. */
  comments: CommentChanges | null;
  /** The update's delete set. */
  ds: UpdateDeleteSet;
  /**
   * The update rewrites clocks the server holds, integrated or pending,
   * with another placement or content; checked only with `document`.
   */
  overlap: boolean;
  /** Where and how it first does ({@link findConflictingOverlap}). */
  conflict: OverlapConflict | null;
  /**
   * Pending structs the update releases as forged map entries, to take
   * out before it is applied ({@link checkMapEntries}); checked only with
   * `document`.
   */
  entries: MapEntryCheck;
};

export type InspectOptions = {
  /** The server's copy: resolves origins, parents and the delete set. */
  document?: Y.Doc;
  /** A live share's schema floor (P4.6). */
  floor?: number;
  /** The document kind's root allowlist; omitted, roots aren't checked. */
  allowedRoots?: ReadonlySet<string>;
  /** Most names (and roots) reported, for logging. Default 3. */
  limit?: number;
  /** Collect the `comments` changes for the validator (§7.3). */
  comments?: boolean;
  /** The sending connection, for the overlap check (`collected-plants.ts`). */
  writer?: object | null;
};

/**
 * Checks an update in one decode: node and mark names against the schema
 * allowlist, and (with `allowedRoots`) the root of every inserted item and
 * every newly deleted one against the document kind's root allowlist
 * (comments design §7.1–§7.2). Null when the update cannot be decoded, so
 * callers fail closed.
 *
 * Content placed directly in the editor fragment (`default`) that is not an
 * element is reported as `#text`: y-tiptap cannot project it and throws. Its
 * position is resolved against `document`, the server's copy. Content whose
 * position is not there yet is allowed: a client resuming from its device
 * copy types before its sync step 2 arrives, and Yjs holds such content
 * pending. If a later update releases it into the fragment, the server sweep
 * (`watchEditorRoot`) deletes it in the same broadcast; the client repair
 * cannot, because y-tiptap throws before reporting invalid content.
 *
 * Roots that aren't known yet pass the same way: a pending item lands in its
 * origin's root, so it lands nowhere new until the update carrying that
 * origin passes this check.
 *
 * Known gap: element attribute keys and marks on inline atom nodes are not
 * checked. y-prosemirror stores no marks on elements, and Tiptap drops
 * unknown attributes.
 */
export function inspectUpdate(
  update: Uint8Array,
  {
    document,
    floor,
    allowedRoots,
    limit = 3,
    comments,
    writer = null,
  }: InspectOptions = {},
): UpdateInspection | null {
  const names: string[] = [];
  const roots: string[] = [];
  // A format run emits a start and an end item with the same key.
  const note = (list: string[], name: string) => {
    if (list.length >= limit) return;
    const shown = name.slice(0, MAX_LOGGED_NAME_LENGTH);
    if (!list.includes(shown)) list.push(shown);
  };
  const reportRoot = (root: string) => {
    if (!allowedRoots?.has(root)) note(roots, root);
    return roots.length < limit;
  };
  const changes = comments ? emptyCommentChanges() : null;
  let ds: UpdateDeleteSet;
  let rootsFailed = false;
  let conflict: OverlapConflict | null = null;
  let entries = noMapEntries();
  /** The root half, apart from names and comments: a throw only marks it failed. */
  const checkRoots = (check: () => void) => {
    if (!allowedRoots || rootsFailed) return;
    try {
      check();
    } catch {
      rootsFailed = true;
    }
  };
  try {
    const decoded = Y.decodeUpdate(update);
    // Yjs keeps one block per client: never check structs it would drop.
    if (hasRepeatedClientBlock(update, decoded.structs)) return null;
    ds = decoded.ds;
    conflict = document
      ? findConflictingOverlap(decoded.structs, document, writer)
      : null;
    const items = decoded.structs.filter(
      (struct): struct is Y.Item => struct instanceof Y.Item,
    );
    const lookup = createUpdateLookup(decoded.structs, document);
    // Never honest either: a map entry Yjs doesn't write (#399).
    entries = checkMapEntries(update, decoded, document, lookup);
    if (entries.forged) note(names, FORGED_MAP_ENTRY_NAME);
    const rootOfType = createTypeRootLookup();
    const placeOf = createRootResolver(
      decoded.structs,
      document,
      rootOfType,
      lookup,
    );
    for (const item of items) {
      // Any name refuses the update, so a full list ends the walk.
      if (names.length >= limit) break;
      const { content } = item;
      if (content instanceof Y.ContentType) {
        if (
          content.type instanceof Y.XmlElement &&
          !isAllowedNodeName(content.type.nodeName, floor)
        )
          note(names, content.type.nodeName);
      } else if (
        content instanceof Y.ContentFormat &&
        !isAllowedMarkKey(content.key, floor)
      ) {
        note(names, markNameFromKey(content.key));
      }
      // Never honest: Yjs would hold it pending and the stored document
      // would no longer load (the production hotfix's rule).
      if (referencesOwnFuture(item)) note(names, FORWARD_REFERENCE_NAME);
      // A partly duplicate struct placed apart from the server's struct it
      // continues is an overlap (`overlap`, retryable): the comments
      // validator still counts it as forged.
      // Names half: loose content placed directly in the editor fragment.
      if (isNonElementContent(item)) {
        const { root, top } = placeOf(item);
        if (top && root === EDITOR_FRAGMENT_NAME)
          note(names, ROOT_CONTENT_NAME);
      }
      // Comments fail closed: a throw here refuses the update.
      if (changes) noteCommentItem(changes, item, placeOf(item));
      checkRoots(() => {
        const { root } = placeOf(item);
        if (typeof root === "string") reportRoot(root);
      });
    }
    if (document && changes)
      // One walk for both: comments need it (fail closed), and reporting a
      // root can't throw.
      forEachNewlyDeleted(ds, document, rootOfType, (deleted, root) => {
        if (root === COMMENTS_ROOT && deleted.parentSub !== null)
          changes.deletedKeys.push(deleted.parentSub);
        if (root !== null && allowedRoots && !rootsFailed) reportRoot(root);
        return true;
      });
    else if (document && roots.length < limit)
      checkRoots(() =>
        forEachNewlyDeleted(
          ds,
          document,
          rootOfType,
          (_deleted, root) => root === null || reportRoot(root),
        ),
      );
  } catch {
    return null;
  }
  return {
    names,
    roots: rootsFailed ? null : roots,
    overlap: conflict !== null,
    conflict,
    entries,
    comments: changes,
    ds,
  };
}

/**
 * Node and mark names in `update` that the schema allowlist does not know, at
 * most `limit` of them (truncated for logging). Null when the update cannot
 * be decoded, so callers fail closed. See {@link inspectUpdate}.
 *
 * `floor`: a live share's schema floor (P4.6): names it doesn't know are
 * reported too, so a newer client can't write what an older one can't read.
 */
export function findDisallowedSchemaNames(
  update: Uint8Array,
  limit = 3,
  document?: Y.Doc,
  floor?: number,
): string[] | null {
  return inspectUpdate(update, { document, floor, limit })?.names ?? null;
}

/**
 * One abuse line for a sweep that removed something. `ip` is the sender of
 * the update that let the content land, which for content Yjs held pending
 * is not necessarily the client that wrote it (an attacker can arrange for it
 * to be an innocent client).
 */
function logRootSweep(
  documentName: string,
  phase: "load" | "update",
  { removed, types }: RootSweep,
  origin?: unknown,
): void {
  if (removed === 0) return;
  logAbuseEvent("editor_root_swept", {
    documentName,
    phase,
    removed,
    types,
    ...senderIp(origin),
  });
}

/** `{ ip }` of the connection whose update a transaction applied, if any. */
function senderIp(origin: unknown): { ip?: string } {
  const ip =
    isTransactionOrigin(origin) && origin.source === "connection"
      ? getPinnedClientIp(origin.connection.request.headers)
      : undefined;
  return ip ? { ip } : {};
}

/** The sweeps a window held back, as one line without an `ip`. */
function logHeldSweeps(documentName: string, window: SweepLogWindow): void {
  if (window.sweeps === 0) return;
  logAbuseEvent("editor_root_swept", {
    documentName,
    phase: "update",
    sweeps: window.sweeps,
    removed: window.removed,
    types: [...window.types],
  });
}

/**
 * Does another connection own `clientId` on `document`? An id is owned by
 * the connection that announced it (Hocuspocus's per-connection client
 * sets), but only while the document still holds a state for it: once the
 * server's awareness times a silent client out, or its connection leaves,
 * the id is free, so a reconnect whose old connection is still half-open
 * isn't frozen until that connection is closed. A silent user's id can
 * then be claimed by someone else, who would only show under it until the
 * owner speaks again; ids are random 32-bit numbers, so a real client
 * never collides with one by chance.
 */
function ownedElsewhere(
  document: beforeHandleAwarenessPayload["document"],
  own: unknown,
  clientId: number,
): boolean {
  if (!document.awareness.getStates().has(clientId)) return false;
  for (const connection of document.getConnections())
    if (connection !== own && document.getClients(connection).has(clientId))
      return true;
  return false;
}

/**
 * One abuse event per document per window: the first occurrence is logged
 * with its fields, the rest are counted and logged as `held` when the next
 * window opens or the document unloads. Keyed by document only: per IP,
 * rotating addresses would bypass it.
 */
class WindowedEventLog {
  private readonly windows = new Map<string, { since: number; held: number }>();

  constructor(
    private readonly event: string,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}

  record(documentName: string, fields: Record<string, unknown>): void {
    const now = this.now();
    const current = this.windows.get(documentName);
    if (current && now - current.since < this.windowMs) {
      current.held += 1;
      return;
    }
    logAbuseEvent(this.event, {
      ...fields,
      documentName,
      held: current?.held ?? 0,
    });
    this.windows.set(documentName, { since: now, held: 0 });
  }

  flush(documentName: string): void {
    const current = this.windows.get(documentName);
    this.windows.delete(documentName);
    if (current && current.held > 0)
      logAbuseEvent(this.event, { documentName, held: current.held });
  }

  flushAll(): void {
    for (const documentName of [...this.windows.keys()])
      this.flush(documentName);
  }
}

/**
 * Enforces document size while updates arrive, not only at save time.
 *
 * The estimate is the last known encoded size plus every update applied
 * since, reset whenever persistence stores the document. Updates only add
 * bytes until a store compacts them, so this overestimates and never lets a
 * document grow past `maxDocumentBytes` in memory between saves.
 */
export class DocumentGuard implements Extension {
  extensionName = "DocumentGuard";
  /** Runs before Logger and persistence so rejected input is never logged or stored. */
  priority = 1000;

  private readonly sizes = new Map<string, SizeEstimate>();
  /** `stored + pending` summed over {@link sizes}. */
  private loadedBytes = 0;
  /** Stored bytes held for documents still loading (the memory budget). */
  private readonly loading = new Map<Y.Doc, number>();
  /** Which documents Hocuspocus holds, from the first load's payload. */
  private instance?: Pick<Hocuspocus, "documents" | "loadingDocuments">;
  private readonly repairTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly sweepLogs = new Map<string, SweepLogWindow>();
  /** Live comment counts per loaded document that holds comments. */
  private readonly commentTallies = new Map<
    string,
    { tally: CommentTally; stop: () => void }
  >();
  /** Per-connection comment writes in the current minute. */
  private readonly commentRates = new WeakMap<
    object,
    { since: number; threads: number; messages: number }
  >();
  /** Connections whose first sync step 2 (the catch-up) has arrived. */
  private readonly caughtUp = new WeakSet<object>();
  /** Per-connection sync checks answered in the current minute. */
  private readonly syncChecks = new WeakMap<
    object,
    { since: number; count: number }
  >();
  private readonly syncCheckLogs: WindowedEventLog;
  private readonly foreignLogs: WindowedEventLog;
  private readonly rootLogs: WindowedEventLog;
  private readonly repairLogs: WindowedEventLog;
  private readonly splitLogs: WindowedEventLog;
  private readonly collectLogs: WindowedEventLog;
  private readonly cutLogs: WindowedEventLog;
  private readonly trimLogs: WindowedEventLog;

  private get commentsMode(): CommentsMode {
    return this.options.comments ?? "off";
  }

  constructor(private readonly options: DocumentGuardOptions) {
    const windowMs = options.sweepLogWindowMs ?? SWEEP_LOG_WINDOW_MS;
    const now = () => (options.now ?? Date.now)();
    this.foreignLogs = new WindowedEventLog(
      "ws_awareness_foreign_client",
      windowMs,
      now,
    );
    this.rootLogs = new WindowedEventLog(ROOT_REJECTED_EVENT, windowMs, now);
    this.repairLogs = new WindowedEventLog(REPAIR_EVENT, windowMs, now);
    this.splitLogs = new WindowedEventLog(MAP_ENTRY_SPLIT_EVENT, windowMs, now);
    this.collectLogs = new WindowedEventLog(
      MAP_ENTRY_COLLECT_EVENT,
      windowMs,
      now,
    );
    this.cutLogs = new WindowedEventLog(OVERLAP_CUT_EVENT, windowMs, now);
    this.trimLogs = new WindowedEventLog(DELETES_TRIMMED_EVENT, windowMs, now);
    this.syncCheckLogs = new WindowedEventLog(
      SYNC_CHECK_REFUSED_EVENT,
      windowMs,
      now,
    );
  }

  /** Call after persistence writes `sizeBytes` for `documentName`. */
  recordStored(documentName: string, sizeBytes: number): void {
    this.forgetSize(documentName);
    this.sizes.set(documentName, { stored: sizeBytes, pending: 0 });
    this.loadedBytes += sizeBytes;
  }

  /** Every loaded document's bytes, plus what loading ones hold. */
  heldBytes(): number {
    const instance = this.instance;
    if (instance)
      for (const documentName of this.sizes.keys()) {
        // A later extension's `afterLoadDocument` threw: Hocuspocus dropped
        // the document without unloading it, so no hook gives its bytes back.
        if (
          !instance.documents.has(documentName) &&
          !instance.loadingDocuments.has(documentName)
        )
          this.forgetSize(documentName);
      }
    let held = this.loadedBytes;
    for (const [document, bytes] of this.loading) {
      // Hocuspocus destroys a document whose load failed, and runs no
      // other hook for it.
      if (document.isDestroyed) this.loading.delete(document);
      else held += bytes;
    }
    return held;
  }

  private forgetSize(documentName: string): void {
    const size = this.sizes.get(documentName);
    if (!size) return;
    this.loadedBytes -= size.stored + size.pending;
    this.sizes.delete(documentName);
  }

  /**
   * The memory budget's load check: refused while the loaded documents and
   * this one's stored state would pass `maxLoadedBytes`. Its stored size
   * is held until it loads, so concurrent loads can't all pass at once.
   * Runs before persistence reads the state (priority).
   */
  async onLoadDocument({
    context,
    document,
    documentName,
    instance,
    requestHeaders,
  }: onLoadDocumentPayload): Promise<void> {
    // One guard per Hocuspocus: `heldBytes()` prunes sizes against this
    // instance's documents, so a second one would lose its sizes (and its
    // size cap) without a word.
    if (this.instance && this.instance !== instance) {
      throw new Error("DocumentGuard serves one Hocuspocus instance");
    }
    this.instance = instance;
    const budget = this.options.maxLoadedBytes ?? 0;
    if (budget <= 0) return;
    const incoming = this.options.storedBytes?.(documentName) ?? 0;
    // An operator's takedown (a direct connection) must work while the
    // server is busy; its document's bytes still count.
    if (!outsideMemoryBudget(documentName) && !isOperatorContext(context)) {
      const held = this.heldBytes();
      if (held >= budget || held + incoming > budget)
        throw guardrailRefusal(SERVER_BUSY.reason, {
          ip: getPinnedClientIp(requestHeaders),
          documentName,
          heldBytes: held,
          storedBytes: incoming,
          limit: budget,
        });
    }
    this.loading.set(document, incoming);
  }

  async afterLoadDocument({
    document,
    documentName,
  }: afterLoadDocumentPayload): Promise<void> {
    try {
      // Who wrote each client's last clocks, for the overlap check (#421).
      watchWriters(document);
      // Every kind: a map entry anywhere can be split (#378 fuzz).
      watchMapEntrySplits(document, (removed, origin) =>
        this.splitLogs.record(documentName, { removed, ...senderIp(origin) }),
      );
      // Every kind, from the stored state on: a pending delete over clocks
      // nobody has sent would delete them as they're written (#413).
      const trimmed = trimPendingDeletes(document);
      if (trimmed > 0)
        this.trimLogs.record(documentName, { phase: "load", trimmed });
      watchPendingDeletes(document, (dropped, origin) =>
        this.trimLogs.record(documentName, {
          phase: "update",
          trimmed: dropped,
          ...senderIp(origin),
        }),
      );
      if (isTabsDocumentId(documentName)) {
        const removed = repairTabsArray(
          document.getArray("tabs"),
          this.options.isDeletedDocument,
        );
        if (removed > 0) {
          logAbuseEvent("tabs_doc_repaired", { documentName, removed });
        }
      } else {
        // Before any client syncs: a stored document poisoned before this
        // release could not be mounted by anyone.
        logRootSweep(documentName, "load", sweepEditorRoot(document));
        watchEditorRoot(document, (sweep, origin) =>
          this.logUpdateSweep(documentName, sweep, origin),
        );
      }
      if (allowedRootsFor(documentName).has(COMMENTS_ROOT))
        this.loadComments(documentName, document);
      this.recordStored(
        documentName,
        Y.encodeStateAsUpdate(document).byteLength,
      );
    } finally {
      // Hocuspocus drops a document whose `afterLoadDocument` threw without
      // destroying it, so the reservation would hold its bytes and the doc.
      this.loading.delete(document);
    }
  }

  /**
   * Before any client connects: deletes anchors, status and messages whose
   * thread head is gone (a reply that raced a delete; §7.3's one load-time
   * cleanup), then counts the live comments and keeps the count current.
   */
  private loadComments(documentName: string, document: Y.Doc): void {
    const map = document.getMap<unknown>(COMMENTS_ROOT);
    const now = () => (this.options.now ?? Date.now)();
    // Values that fail the entry check as stored (not plain records, or
    // stored before the validator): readers can't take them.
    const invalid = findInvalidKeys(map, { now: now() });
    if (invalid.length > 0) {
      document.transact(() => {
        for (const key of invalid) map.delete(key);
      }, COMMENT_VALUE_SWEEP_ORIGIN);
      logAbuseEvent(REPAIR_EVENT, {
        documentName,
        phase: "load",
        removed: invalid.length,
      });
    }
    const orphans = findOrphanKeys(map);
    if (orphans.length > 0) {
      document.transact(() => {
        for (const key of orphans) map.delete(key);
      }, COMMENT_ORPHAN_ORIGIN);
      logAbuseEvent("comments_orphans_removed", {
        documentName,
        removed: orphans.length,
      });
    }
    this.commentTallies.get(documentName)?.stop();
    const tally = tallyComments(map);
    const stopTally = trackComments(map, tally);
    // After every change: the stored values, checked again (§7.3 backstop).
    const stopSweep = watchCommentValues(
      map,
      ({ removed, restored, reasons }) =>
        this.repairLogs.record(documentName, {
          phase: "update",
          removed,
          restored,
          reasons,
        }),
      { now, mode: () => this.commentsMode, tally },
    );
    this.commentTallies.set(documentName, {
      tally,
      stop: () => {
        stopSweep();
        stopTally();
      },
    });
  }

  async beforeHandleMessage({
    documentName,
    update,
    requestHeaders,
    document,
    connection,
  }: beforeHandleMessagePayload): Promise<void> {
    const check = readSyncCheck(update);
    if (check !== false) {
      this.answerSyncCheck(
        check,
        connection,
        document,
        documentName,
        requestHeaders,
      );
      return;
    }
    const frame = readSyncUpdate(update);
    if (frame === null) return;
    if (frame === MALFORMED) {
      this.refuseSchema(requestHeaders, documentName, null);
    }
    const { syncType, payload } = frame;
    // A connection's first sync step 2 carries what it wrote offline: it is
    // capped but never rate-limited (§7.4). Later ones count.
    let catchUp = false;
    if (syncType === SYNC_STEP_2 && connection) {
      catchUp = !this.caughtUp.has(connection);
      this.caughtUp.add(connection);
    }
    if (payload.byteLength <= EMPTY_UPDATE_BYTES) return;
    // Size first: arithmetic, and a delete-only update decodes to no structs.
    this.refuseOverCap(payload, update, document, documentName, requestHeaders);
    this.refuseOverBudget(
      payload,
      update,
      document,
      documentName,
      requestHeaders,
    );
    // Before the checks, which then see the pending structs it keeps.
    this.cutPendingConflicts(payload, document, documentName, requestHeaders);
    // Share documents keep to the share floor's names (plan §6, P4.6).
    const floor = isShareNamespace(documentName)
      ? SHARE_SCHEMA_FLOOR
      : undefined;
    const mode = this.options.rootAllowlist ?? "log";
    const roots = allowedRootsFor(documentName);
    const found = inspectUpdate(payload, {
      document,
      floor,
      allowedRoots: mode === "off" ? undefined : roots,
      comments: roots.has(COMMENTS_ROOT),
      writer: connection ?? null,
    });
    if (found === null || found.names.length > 0) {
      this.refuseSchema(requestHeaders, documentName, found?.names ?? null);
    }
    // Roots before overlaps: a disallowed root is never honest, so with
    // `on` it stops sync (`schema_rejected`) even when it also overlaps.
    if (found.roots === null || found.roots.length > 0)
      this.refuseRoots(requestHeaders, documentName, found.roots, mode);
    if (found.conflict)
      this.refuseOverlap(
        requestHeaders,
        documentName,
        found.conflict,
        connection,
      );
    if (found.comments)
      this.checkComments(found.comments, {
        document,
        documentName,
        requestHeaders,
        connection,
        rated: !catchUp,
      });
    // Last: the update is accepted, and what it releases must not land.
    const { entries } = found;
    if (hasPendingEntries(entries)) {
      const { dropped, collected } = rewritePendingStructs(
        document,
        entries.cut,
        entries.replace,
      );
      this.collectLogs.record(documentName, {
        collected: collected + collectPendingEntries(document, entries.collect),
        dropped,
        ip: getPinnedClientIp(requestHeaders),
      });
    }
    // Pending deletes over clocks a cut or a collect just freed would
    // delete the update's own structs there as it lands (#413).
    this.trimDeletes(document, documentName, requestHeaders);
  }

  /**
   * Echoes a sync check to the connection that sent it, and to no other
   * (`lib/sync/sync-check.ts`, #428). Sent from here because Hocuspocus
   * awaits this hook for each of a connection's frames in turn: every
   * earlier frame of the connection has been applied and acknowledged, and
   * a refused one closed the document before this frame was read. Nothing
   * relays the marker: Hocuspocus forwards a client's stateless frame only
   * to `onStateless`, which this server doesn't define. Malformed checks and
   * those past {@link SYNC_CHECKS_PER_MINUTE} go unanswered (the session
   * then syncs again, then pauses), logged once per document per window.
   */
  private answerSyncCheck(
    nonce: string | null,
    connection: beforeHandleMessagePayload["connection"] | undefined,
    document: beforeHandleMessagePayload["document"] | undefined,
    documentName: string,
    requestHeaders: Headers,
  ): void {
    if (!connection) return;
    const refuse = (why: "malformed" | "rate") =>
      this.syncCheckLogs.record(documentName, {
        ip: getPinnedClientIp(requestHeaders),
        why,
      });
    if (nonce === null) {
      refuse("malformed");
      return;
    }
    const now = (this.options.now ?? Date.now)();
    let window = this.syncChecks.get(connection);
    if (!window || now - window.since >= 60_000) {
      window = { since: now, count: 0 };
      this.syncChecks.set(connection, window);
    }
    if (window.count >= SYNC_CHECKS_PER_MINUTE) {
      refuse("rate");
      return;
    }
    window.count += 1;
    // Everything applied before the check reaches every connection before
    // its echo (#442): Hocus batches broadcasts to the end of the turn
    // (`BROADCAST_FLUSH_OPTIONS`), while the echo goes out at once, so a
    // frame applied in the same turn would otherwise reach the sender after
    // it. A relaying session counts its relay on the echo only if no other
    // items at those clocks came first. Safe for the root sweep: it runs in
    // the fragment observer, a follow-on transaction in the same synchronous
    // `applyUpdate` as the releasing update, so its deletion is pending
    // before the check frame is read and goes out here with that update, as
    // it would at the turn's end. Checks are rate-limited.
    document?.flush?.();
    connection.sendStateless?.(encodeSyncChecked(nonce));
  }

  /**
   * Before an update is applied: cuts the pending structs it overlaps
   * without repeating them exactly, so it lands instead of being refused
   * (#414, {@link pendingOverlapCuts}), and drops the pending deletes over
   * every clock it writes, so none takes what it writes there (#413,
   * `pending-deletes.ts`). Free while nothing is pending; otherwise the
   * update is decoded once more. A cut stands even if a later check
   * refuses the update: pending structs are only ever lost to whoever
   * holds no copy, since an honest owner re-sends its own.
   */
  private cutPendingConflicts(
    payload: Uint8Array,
    document: Y.Doc,
    documentName: string,
    requestHeaders: Headers,
  ): void {
    const { pendingStructs, pendingDs } = document.store;
    if (!pendingStructs && !pendingDs) return;
    let structs: readonly unknown[];
    try {
      structs = Y.decodeUpdate(payload).structs;
    } catch {
      return; // inspectUpdate refuses it
    }
    const { cuts, conflict } = pendingOverlapCuts(structs, document);
    if (cuts.size > 0) {
      const { dropped } = rewritePendingStructs(
        document,
        cuts,
        new ClockRuns(),
      );
      this.cutLogs.record(documentName, {
        dropped,
        // `deleted`: alike but for deleted content on one side, as an
        // honest re-send of structs deleted since is too.
        kind: conflict ? "conflict" : "deleted",
        ip: getPinnedClientIp(requestHeaders),
      });
    }
    this.trimDeletes(document, documentName, requestHeaders, structs);
  }

  /**
   * {@link trimPendingDeletes} before an update is applied, logged; with
   * the update's `structs`, also over the clocks they write.
   */
  private trimDeletes(
    document: Y.Doc,
    documentName: string,
    requestHeaders: Headers,
    structs?: readonly unknown[],
  ): void {
    const trimmed = trimPendingDeletes(
      document,
      structs && writtenRuns(structs),
    );
    if (trimmed > 0)
      this.trimLogs.record(documentName, {
        phase: "update",
        trimmed,
        ip: getPinnedClientIp(requestHeaders),
      });
  }

  /**
   * The comments validator (§7.3) and the per-connection rates (§7.4) for
   * an update in a document kind that holds comments. Updates that don't
   * touch `comments` return at once.
   */
  private checkComments(
    changes: CommentChanges,
    {
      document,
      documentName,
      requestHeaders,
      connection,
      rated,
    }: {
      document: Y.Doc;
      documentName: string;
      requestHeaders: Headers;
      connection: object | undefined;
      rated: boolean;
    },
  ): void {
    if (
      changes.writes.length === 0 &&
      changes.unresolvedValues === 0 &&
      changes.deletedKeys.length === 0 &&
      changes.forged === 0
    )
      return;
    const map = document.getMap<unknown>(COMMENTS_ROOT);
    const tally =
      this.commentTallies.get(documentName)?.tally ?? tallyComments(map);
    const now = (this.options.now ?? Date.now)();
    const verdict = validateCommentChanges(changes, {
      map,
      tally,
      mode: this.commentsMode,
      now,
    });
    const ip = getPinnedClientIp(requestHeaders);
    if (!verdict.ok) {
      logAbuseEvent("ws_comment_rejected", {
        ip,
        documentName,
        code: verdict.code,
        reason: verdict.reason,
      });
      throw verdict.code === "comments_full"
        ? COMMENTS_FULL
        : verdict.code === "comments_unresolved"
          ? COMMENTS_UNRESOLVED
          : SCHEMA_REJECTED;
    }
    if (!rated || !connection) return;
    if (verdict.newThreads === 0 && verdict.newMessages === 0) return;
    const rates = this.options.commentRates ?? DEFAULT_COMMENT_RATES;
    let window = this.commentRates.get(connection);
    if (!window || now - window.since >= COMMENT_RATE_WINDOW_MS) {
      window = { since: now, threads: 0, messages: 0 };
      this.commentRates.set(connection, window);
    }
    const over =
      window.threads + verdict.newThreads > rates.threadsPerMinute
        ? "threads"
        : window.messages + verdict.newMessages > rates.messagesPerMinute
          ? "messages"
          : null;
    if (over) {
      logAbuseEvent("ws_comment_rate", { ip, documentName, over });
      throw COMMENT_RATE;
    }
    window.threads += verdict.newThreads;
    window.messages += verdict.newMessages;
  }

  /**
   * An update writing to a root its document kind doesn't allow (comments
   * design §7.1). `on` closes with `schema_rejected` and logs every refusal,
   * as for unknown names; `log` applies the update and logs once per
   * document per window, so a client looping on it can't flood the log.
   */
  private refuseRoots(
    requestHeaders: beforeHandleMessagePayload["requestHeaders"],
    documentName: string,
    roots: string[] | null,
    mode: RootAllowlistMode,
  ): void {
    // `roots: null`: the check failed. `on` fails closed; `log` never
    // refuses, whatever happened.
    const fields = {
      ip: getPinnedClientIp(requestHeaders),
      kind: documentKindOf(documentName),
      ...(roots === null ? { roots: [], failed: true } : { roots }),
    };
    if (mode !== "on") {
      this.rootLogs.record(documentName, { ...fields, enforced: false });
      return;
    }
    logAbuseEvent(ROOT_REJECTED_EVENT, {
      ...fields,
      documentName,
      enforced: true,
    });
    throw SCHEMA_REJECTED;
  }

  /**
   * Closes with `update_overlap` (retryable): see {@link UPDATE_OVERLAP}.
   * For a `placement`, `content` or `gc` conflict, first tells the sender which
   * of its clocks someone else wrote (`lib/sync/overlap-hint.ts`); the
   * hint goes on the same socket, so it arrives before the close.
   */
  private refuseOverlap(
    requestHeaders: beforeHandleMessagePayload["requestHeaders"],
    documentName: string,
    { client, clock, kind }: OverlapConflict,
    connection: beforeHandleMessagePayload["connection"] | undefined,
  ): never {
    logAbuseEvent("ws_update_overlap", {
      ip: getPinnedClientIp(requestHeaders),
      documentName,
      kind,
    });
    if (kind === "placement" || kind === "content" || kind === "gc")
      connection?.sendStateless?.(
        encodeOverlapHint({
          client,
          clock,
          ...(kind === "gc" ? { kind } : {}),
        }),
      );
    throw UPDATE_OVERLAP;
  }

  /** Closes with `schema_rejected`; undecodable input logs `names: []`. */
  private refuseSchema(
    requestHeaders: beforeHandleMessagePayload["requestHeaders"],
    documentName: string,
    names: string[] | null,
  ): never {
    logAbuseEvent("ws_unknown_schema_name", {
      ip: getPinnedClientIp(requestHeaders),
      documentName,
      names: names ?? [],
    });
    throw SCHEMA_REJECTED;
  }

  /** Closes with `document_too_large` when `payload` would pass the cap. */
  private refuseOverCap(
    payload: Uint8Array,
    frame: Uint8Array,
    document: Y.Doc,
    documentName: string,
    requestHeaders: beforeHandleMessagePayload["requestHeaders"],
  ): void {
    const size = this.sizes.get(documentName);
    if (!size) return;
    const limit = this.options.maxDocumentBytes(documentName);
    const estimatedBytes = size.stored + size.pending + frame.byteLength;
    if (estimatedBytes <= limit) return;
    if (addsNoItems(payload, document)) return;
    logAbuseEvent("ws_update_too_large", {
      ip: getPinnedClientIp(requestHeaders),
      documentName,
      estimatedBytes,
      limit,
    });
    throw DOCUMENT_TOO_LARGE;
  }

  /**
   * Closes with `server_busy` when `payload` adds content while every
   * loaded document together would pass `maxLoadedBytes`. Deletions pass,
   * as at the size cap.
   */
  private refuseOverBudget(
    payload: Uint8Array,
    frame: Uint8Array,
    document: Y.Doc,
    documentName: string,
    requestHeaders: beforeHandleMessagePayload["requestHeaders"],
  ): void {
    const budget = this.options.maxLoadedBytes ?? 0;
    if (budget <= 0 || outsideMemoryBudget(documentName)) return;
    const estimatedBytes = this.heldBytes() + frame.byteLength;
    if (estimatedBytes <= budget) return;
    if (addsNoItems(payload, document)) return;
    logAbuseEvent("ws_server_busy", {
      ip: getPinnedClientIp(requestHeaders),
      documentName,
      estimatedBytes,
      limit: budget,
    });
    throw SERVER_BUSY;
  }

  async onChange({
    document,
    documentName,
    update,
  }: onChangePayload): Promise<void> {
    const size = this.sizes.get(documentName);
    if (size) {
      size.pending += update.byteLength;
      this.loadedBytes += update.byteLength;
    }
    if (isTabsDocumentId(documentName))
      this.scheduleTabsRepair(documentName, document);
  }

  /**
   * Awareness is relayed for any client id a connection names, so without
   * this a client could overwrite another person's presence (their name,
   * their caret) or mark itself a viewer (P4.7 review).
   * - A state naming a client id another connection owns
   *   ({@link ownedElsewhere}) is dropped and logged, at most once per
   *   document per window (`ws_awareness_foreign_client`).
   * - A removal of such an id is dropped silently: ordinary clients send
   *   them, removing peers they timed out (y-protocols' check interval),
   *   whenever someone's computer sleeps. Only the owner's own removal, or
   *   its connection leaving, removes a state.
   * - `viewer` is the server's: share documents set it per connection
   *   (`share-server.ts`); everywhere else nobody is a viewer, so it is
   *   deleted.
   */
  async beforeHandleAwareness({
    states,
    removedClients,
    documentName,
    requestHeaders,
    document,
    connection,
  }: beforeHandleAwarenessPayload): Promise<void> {
    if (connection) {
      for (const clientId of removedClients)
        if (ownedElsewhere(document, connection, clientId))
          removedClients.delete(clientId);
      for (const clientId of states.keys()) {
        if (!ownedElsewhere(document, connection, clientId)) continue;
        states.delete(clientId);
        this.foreignLogs.record(documentName, {
          ip: getPinnedClientIp(requestHeaders),
        });
      }
    }
    if (!isShareNamespace(documentName))
      for (const state of states.values())
        if (state && typeof state === "object") delete state.viewer;
    for (const [clientId, state] of states) {
      const bytes = JSON.stringify(state ?? null).length;
      if (bytes <= this.options.maxAwarenessStateBytes) continue;
      states.delete(clientId);
      logAbuseEvent("ws_awareness_too_large", {
        ip: getPinnedClientIp(requestHeaders),
        documentName,
        bytes,
      });
    }
  }

  async afterUnloadDocument({
    documentName,
  }: afterUnloadDocumentPayload): Promise<void> {
    const sweepLog = this.sweepLogs.get(documentName);
    if (sweepLog) logHeldSweeps(documentName, sweepLog);
    this.sweepLogs.delete(documentName);
    this.foreignLogs.flush(documentName);
    this.rootLogs.flush(documentName);
    this.repairLogs.flush(documentName);
    this.splitLogs.flush(documentName);
    this.collectLogs.flush(documentName);
    this.cutLogs.flush(documentName);
    this.trimLogs.flush(documentName);
    this.syncCheckLogs.flush(documentName);
    this.commentTallies.get(documentName)?.stop();
    this.commentTallies.delete(documentName);
    this.forgetSize(documentName);
    clearTimeout(this.repairTimers.get(documentName));
    this.repairTimers.delete(documentName);
  }

  async onDestroy(): Promise<void> {
    for (const timer of this.repairTimers.values()) clearTimeout(timer);
    this.repairTimers.clear();
    for (const [documentName, sweepLog] of this.sweepLogs) {
      logHeldSweeps(documentName, sweepLog);
    }
    this.sweepLogs.clear();
    this.foreignLogs.flushAll();
    this.rootLogs.flushAll();
    this.repairLogs.flushAll();
    this.splitLogs.flushAll();
    this.collectLogs.flushAll();
    this.cutLogs.flushAll();
    this.trimLogs.flushAll();
    this.syncCheckLogs.flushAll();
    for (const { stop } of this.commentTallies.values()) stop();
    this.commentTallies.clear();
  }

  /**
   * Logs the first sweep of a document per window and counts the rest, so a
   * client sending stray content in a loop cannot flood the log. The count
   * is logged when the next window opens, or when the document unloads.
   * Keyed by document only: per IP, rotating addresses would bypass it.
   */
  private logUpdateSweep(
    documentName: string,
    sweep: RootSweep,
    origin: unknown,
  ): void {
    const now = (this.options.now ?? Date.now)();
    const windowMs = this.options.sweepLogWindowMs ?? SWEEP_LOG_WINDOW_MS;
    const current = this.sweepLogs.get(documentName);
    if (current && now - current.since < windowMs) {
      current.sweeps += 1;
      current.removed += sweep.removed;
      for (const type of sweep.types) current.types.add(type);
      return;
    }
    if (current) logHeldSweeps(documentName, current);
    logRootSweep(documentName, "update", sweep, origin);
    this.sweepLogs.set(documentName, {
      since: now,
      sweeps: 0,
      removed: 0,
      types: new Set(),
    });
  }

  private scheduleTabsRepair(documentName: string, document: Y.Doc): void {
    if (this.repairTimers.has(documentName)) return;
    const timer = setTimeout(() => {
      this.repairTimers.delete(documentName);
      const removed = repairTabsArray(
        document.getArray("tabs"),
        this.options.isDeletedDocument,
      );
      if (removed > 0) {
        logAbuseEvent("tabs_doc_repaired", { documentName, removed });
      }
    }, this.options.tabsRepairDelayMs ?? 100);
    this.repairTimers.set(documentName, timer);
  }
}
