import type {
  afterLoadDocumentPayload,
  afterUnloadDocumentPayload,
  beforeHandleAwarenessPayload,
  beforeHandleMessagePayload,
  Extension,
  onChangePayload,
} from "@hocuspocus/server";
import { isTransactionOrigin } from "@hocuspocus/server";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";

import {
  isAllowedMarkKey,
  isAllowedNodeName,
  markNameFromKey,
} from "@/lib/schema-names";
import { logAbuseEvent } from "@/lib/security/abuse-log";
import { getPinnedClientIp } from "@/lib/security/client-ip";
import { isTabsDocumentId } from "@/lib/security/doc-id-validator";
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
import {
  decodeFrameHeader,
  HOCUS_SYNC_MESSAGE_TYPES,
} from "@/lib/security/hocus-frame";
import { repairTabsArray } from "@/lib/security/tabs-doc-repair";
import { hasConflictingOverlap } from "@/lib/security/update-overlap";
import { isShareNamespace } from "@/lib/sharing/share-name";
import { SHARE_SCHEMA_FLOOR } from "@/lib/sharing/share-schema";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

/** Close code for an update that would push a document past its cap. */
export const DOCUMENT_TOO_LARGE = {
  code: 4413,
  reason: "document_too_large",
} as const;

/** Close for an update naming a node or mark outside the schema allowlist. */
export const SCHEMA_REJECTED = {
  code: 4422,
  reason: "schema_rejected",
} as const;

/**
 * Close for an update rewriting clocks the server holds with another
 * placement or content (`update-overlap.ts`). Retryable, unlike
 * `schema_rejected`: an honest client hits it only in a race with its own
 * sync step 2, and its retry diffs against the server's new state.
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
};

/** Logged for an update writing to a root its document kind doesn't allow. */
const ROOT_REJECTED_EVENT = "ws_root_rejected";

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
/** An encoded Yjs update with no structs and no deletions is `[0, 0]`. */
const EMPTY_UPDATE_BYTES = 2;

/** A sync frame whose body cannot be decoded; it must never be applied. */
const MALFORMED = Symbol("malformed-sync-frame");

/**
 * The Yjs update carried by a Sync / SyncReply step 2 or update frame.
 * Null for frames that carry none (awareness, auth, step 1, stateless).
 * `MALFORMED` for a sync frame that does not decode. Decoded with lib0, as
 * Hocuspocus does, so padded varints and out-of-range lengths cannot make
 * the guard and the server disagree about what a frame contains.
 */
function readSyncUpdate(
  frame: Uint8Array,
): Uint8Array | null | typeof MALFORMED {
  try {
    const { decoder, messageType } = decodeFrameHeader(frame);
    if (!HOCUS_SYNC_MESSAGE_TYPES.has(messageType)) return null;
    const syncType = decoding.readVarUint(decoder);
    if (syncType === SYNC_STEP_1) return null;
    if (syncType !== SYNC_STEP_2 && syncType !== SYNC_UPDATE) return MALFORMED;
    return decoding.readVarUint8Array(decoder);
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
    update.byteLength > EMPTY_UPDATE_BYTES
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

/** Reported for content stored directly in the editor fragment. */
const ROOT_CONTENT_NAME = "#text";

/**
 * Where an item lands: the name of its top-level type (`null`: nowhere,
 * Yjs will discard it; `undefined`: not known yet, its origin is in
 * neither the update nor the server's document) and whether it sits
 * directly in that root rather than inside a nested type.
 */
type Placement = { root: string | null | undefined; top: boolean };

const PLACEMENT_UNKNOWN: Placement = { root: undefined, top: false };
const PLACEMENT_NOWHERE: Placement = { root: null, top: false };

/** The decoded delete set of an update. */
type UpdateDeleteSet = ReturnType<typeof Y.decodeUpdate>["ds"];

/**
 * The root a type of the server's document belongs to: pointer hops up its
 * parents, memoised per type, then a lookup among the document's few roots.
 */
function createTypeRootLookup(): (
  type: Y.AbstractType<unknown>,
) => string | null {
  const memo = new Map<Y.AbstractType<unknown>, string | null>();
  return (type) => {
    const visited: Y.AbstractType<unknown>[] = [];
    let current = type;
    let root: string | null;
    for (;;) {
      const known = memo.get(current);
      if (known !== undefined) {
        root = known;
        break;
      }
      visited.push(current);
      const item = current._item;
      if (item === null) {
        root = Y.findRootTypeKey(current) ?? null;
        break;
      }
      const parent = item.parent;
      if (!(parent instanceof Y.AbstractType)) {
        root = null;
        break;
      }
      current = parent;
    }
    for (const seen of visited) memo.set(seen, root);
    return root;
  };
}

/**
 * Finds the root type each item of an update lands in. An item encodes its
 * parent only when it has no origin; otherwise it inherits the parent of its
 * left (or right) origin, found among the update's own items or, failing
 * that, in the server's document. A parent encoded as an item id is a
 * nested type: its root is the root of the item that holds it.
 *
 * Iterative (origin chains and nesting hops alike), so a hostile chain
 * can't overflow the stack; memoised, so each item is walked once.
 */
function createRootResolver(
  structs: readonly Y.Item[],
  document: Y.Doc | undefined,
  rootOfType: (type: Y.AbstractType<unknown>) => string | null,
): (item: Y.Item) => Placement {
  const byClient = new Map<number, Y.Item[]>();
  for (const struct of structs) {
    const items = byClient.get(struct.id.client) ?? [];
    items.push(struct);
    byClient.set(struct.id.client, items);
  }
  const memo = new Map<Y.Item, Placement>();

  /** Items of one client arrive in clock order: binary search the range. */
  function findInUpdate(id: Y.ID): Y.Item | undefined {
    const items = byClient.get(id.client);
    if (!items) return undefined;
    let low = 0;
    let high = items.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const item = items[middle];
      if (id.clock < item.id.clock) high = middle - 1;
      else if (id.clock >= item.id.clock + item.length) low = middle + 1;
      else return item;
    }
    return undefined;
  }

  /**
   * The placement of an item next to `id` (its origin) or, with `inside`,
   * inside the type that item `id` holds, from the server's document.
   */
  function placeInDocument(id: Y.ID, inside: boolean): Placement {
    if (!document) return PLACEMENT_UNKNOWN;
    let found: Y.AbstractStruct;
    try {
      found = Y.getItem(document.store, id);
    } catch {
      return PLACEMENT_UNKNOWN;
    }
    // Yjs discards an item whose origin or parent was garbage collected.
    if (!(found instanceof Y.Item)) return PLACEMENT_NOWHERE;
    if (inside) {
      const { content } = found;
      if (!(content instanceof Y.ContentType)) return PLACEMENT_NOWHERE;
      return { root: rootOfType(content.type), top: false };
    }
    const parent = found.parent;
    if (!(parent instanceof Y.AbstractType)) return PLACEMENT_NOWHERE;
    return { root: rootOfType(parent), top: parent._item === null };
  }

  return (item) => {
    // Items found along origin chains; a new segment starts at each hop
    // from a nested item to the item holding its type.
    const segments: Y.Item[][] = [];
    let segment: Y.Item[] = [];
    // A Set, not `includes`: a hostile chain would make that quadratic.
    const seen = new Set<Y.Item>();
    let current = item;
    let placement: Placement;
    for (;;) {
      const known = memo.get(current);
      if (known) {
        placement = known;
        break;
      }
      if (seen.has(current)) {
        placement = PLACEMENT_UNKNOWN;
        break;
      }
      seen.add(current);
      segment.push(current);
      const parent = current.parent as unknown;
      if (typeof parent === "string") {
        placement = { root: parent, top: true };
        break;
      }
      if (parent !== null) {
        const id = parent as Y.ID;
        const holder = findInUpdate(id);
        if (holder === undefined) {
          placement = placeInDocument(id, true);
          break;
        }
        segments.push(segment);
        segment = [];
        current = holder;
        continue;
      }
      const origin = current.origin ?? current.rightOrigin;
      if (!origin) {
        placement = PLACEMENT_UNKNOWN;
        break;
      }
      const next = findInUpdate(origin);
      if (next === undefined || seen.has(next)) {
        placement = placeInDocument(origin, false);
        break;
      }
      current = next;
    }
    for (const visited of segment) memo.set(visited, placement);
    if (segments.length > 0) {
      const nested: Placement =
        placement.root === undefined
          ? PLACEMENT_UNKNOWN
          : { root: placement.root, top: false };
      for (const held of segments)
        for (const visited of held) memo.set(visited, nested);
    }
    return memo.get(item) ?? placement;
  };
}

/**
 * Calls `report` with the root of every item the delete set newly deletes
 * on the server (comments design §7.2), until it returns `false`. Walks the
 * server's structs in each range as Yjs does when it applies deletes, so
 * the cost is of the same order; items already deleted change nothing and
 * are skipped. Items only in the update are checked as insertions.
 */
function forEachDeletedRoot(
  ds: UpdateDeleteSet,
  document: Y.Doc,
  rootOfType: (type: Y.AbstractType<unknown>) => string | null,
  report: (root: string) => boolean,
): void {
  for (const [client, deletes] of ds.clients) {
    const structs = document.store.clients.get(client);
    if (!structs || structs.length === 0) continue;
    const last = structs[structs.length - 1];
    const state = last.id.clock + last.length;
    for (const { clock, len } of deletes) {
      if (len <= 0 || clock >= state) continue;
      const end = clock + len;
      for (
        let index = Y.findIndexSS(structs, clock);
        index < structs.length;
        index++
      ) {
        const struct = structs[index];
        if (struct.id.clock >= end) break;
        if (!(struct instanceof Y.Item) || struct.deleted) continue;
        const parent = struct.parent;
        if (!(parent instanceof Y.AbstractType)) continue;
        const root = rootOfType(parent);
        if (root !== null && !report(root)) return;
      }
    }
  }
}

/** What {@link inspectUpdate} found; each list is capped at `limit`. */
export type UpdateInspection = {
  /** Node and mark names outside the schema (or `#text` in the fragment). */
  names: string[];
  /**
   * Roots outside `allowedRoots` that the update inserts into or deletes
   * from; null when the root check itself failed (it runs apart from the
   * name check, so a failure there never refuses on its own: the caller
   * decides by its mode).
   */
  roots: string[] | null;
  /**
   * The update rewrites clocks the server holds, integrated or pending,
   * with another placement or content ({@link hasConflictingOverlap});
   * checked only with `document`.
   */
  overlap: boolean;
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
  { document, floor, allowedRoots, limit = 3 }: InspectOptions = {},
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
  let rootsFailed = false;
  let overlap = false;
  /** The root half, apart from the names: a throw only marks it failed. */
  const checkRoots = (check: () => void) => {
    if (!allowedRoots || rootsFailed) return;
    try {
      check();
    } catch {
      rootsFailed = true;
    }
  };
  try {
    const { structs, ds } = Y.decodeUpdate(update);
    overlap = document ? hasConflictingOverlap(structs, document) : false;
    const items = structs.filter(
      (struct): struct is Y.Item => struct instanceof Y.Item,
    );
    const rootOfType = createTypeRootLookup();
    const placeOf = createRootResolver(items, document, rootOfType);
    for (const item of items) {
      if (names.length >= limit && (!allowedRoots || roots.length >= limit))
        break;
      if (referencesOwnFuture(item)) note(names, FORWARD_REFERENCE_NAME);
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
      // Names half: loose content placed directly in the editor fragment.
      if (isNonElementContent(item)) {
        const { root, top } = placeOf(item);
        if (top && root === EDITOR_FRAGMENT_NAME)
          note(names, ROOT_CONTENT_NAME);
      }
      checkRoots(() => {
        const { root } = placeOf(item);
        if (typeof root === "string") reportRoot(root);
      });
    }
    if (document && roots.length < limit)
      checkRoots(() =>
        forEachDeletedRoot(ds, document, rootOfType, reportRoot),
      );
  } catch {
    return null;
  }
  return { names, roots: rootsFailed ? null : roots, overlap };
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
  const ip =
    isTransactionOrigin(origin) && origin.source === "connection"
      ? getPinnedClientIp(origin.connection.request.headers)
      : undefined;
  logAbuseEvent("editor_root_swept", {
    documentName,
    phase,
    removed,
    types,
    ...(ip ? { ip } : {}),
  });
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
  private readonly repairTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly sweepLogs = new Map<string, SweepLogWindow>();
  private readonly foreignLogs: WindowedEventLog;
  private readonly rootLogs: WindowedEventLog;

  constructor(private readonly options: DocumentGuardOptions) {
    const windowMs = options.sweepLogWindowMs ?? SWEEP_LOG_WINDOW_MS;
    const now = () => (options.now ?? Date.now)();
    this.foreignLogs = new WindowedEventLog(
      "ws_awareness_foreign_client",
      windowMs,
      now,
    );
    this.rootLogs = new WindowedEventLog(ROOT_REJECTED_EVENT, windowMs, now);
  }

  /** Call after persistence writes `sizeBytes` for `documentName`. */
  recordStored(documentName: string, sizeBytes: number): void {
    this.sizes.set(documentName, { stored: sizeBytes, pending: 0 });
  }

  async afterLoadDocument({
    document,
    documentName,
  }: afterLoadDocumentPayload): Promise<void> {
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
    this.recordStored(documentName, Y.encodeStateAsUpdate(document).byteLength);
  }

  async beforeHandleMessage({
    documentName,
    update,
    requestHeaders,
    document,
  }: beforeHandleMessagePayload): Promise<void> {
    const payload = readSyncUpdate(update);
    if (payload === null) return;
    if (payload === MALFORMED) {
      this.refuseSchema(requestHeaders, documentName, null);
    }
    if (payload.byteLength <= EMPTY_UPDATE_BYTES) return;
    // Size first: arithmetic, and a delete-only update decodes to no structs.
    this.refuseOverCap(payload, update, document, documentName, requestHeaders);
    // Share documents keep to the share floor's names (plan §6, P4.6).
    const floor = isShareNamespace(documentName)
      ? SHARE_SCHEMA_FLOOR
      : undefined;
    const mode = this.options.rootAllowlist ?? "log";
    const found = inspectUpdate(payload, {
      document,
      floor,
      allowedRoots: mode === "off" ? undefined : allowedRootsFor(documentName),
    });
    if (found === null || found.names.length > 0) {
      this.refuseSchema(requestHeaders, documentName, found?.names ?? null);
    }
    if (found.overlap) this.refuseOverlap(requestHeaders, documentName);
    if (found.roots === null || found.roots.length > 0)
      this.refuseRoots(requestHeaders, documentName, found.roots, mode);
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

  /** Closes with `update_overlap` (retryable): see {@link UPDATE_OVERLAP}. */
  private refuseOverlap(
    requestHeaders: beforeHandleMessagePayload["requestHeaders"],
    documentName: string,
  ): never {
    logAbuseEvent("ws_update_overlap", {
      ip: getPinnedClientIp(requestHeaders),
      documentName,
    });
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

  async onChange({
    document,
    documentName,
    update,
  }: onChangePayload): Promise<void> {
    const size = this.sizes.get(documentName);
    if (size) size.pending += update.byteLength;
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
    this.sizes.delete(documentName);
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
