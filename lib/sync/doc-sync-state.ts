/**
 * A document's sync state as a pure reducer (desktop architecture §6.1,
 * plan D-A10 and §5.5). `(state, event) → state`, with no imports and no
 * clock: the driver (P4.4) feeds it provider and network events, persists
 * what {@link persistedRemote} returns in `remotes`, and asks
 * {@link retryDelayMs} how long to wait before the next try.
 *
 * Three parts are kept apart, as §6.1 requires:
 * - **sync** ({@link SyncState}): this reducer;
 * - **editability** ({@link readOnlyReasonOf}): a priority over the
 *   library's and the schema guard's flags and the sync state;
 * - **app health** ({@link AppHealth}): not a document state at all.
 * The status chip is a pure function of the three
 * (`components/desktop/status-chip/present.ts`).
 *
 * Rules (§6.1 "Live rules"):
 * - Every refusal ends in a stop or a jittered backoff (2 s base, doubling,
 *   5 min cap, ±50%).
 * - `share_unavailable` is never terminal (P4.4's retry contract): a valid
 *   token gets it for up to a minute while its share is over the
 *   failed-token limit, so it waits like a busy server. Only the end
 *   reasons (`sharing_stopped`, `link_reset`, `expired`, `removed`) end a
 *   share.
 * - An unknown reason pauses as `refused` and is never retried on its own.
 * - A captive portal (an HTML answer or a TLS error) is Offline, never a
 *   refusal.
 * - Paused reasons persist, except busy and transient, so a restart
 *   never redials a document the server refused.
 * - `update_overlap` (the guard's overlap rule), `comments_unresolved` and
 *   `comment_rate` (comments design §7.3–§7.4) are transient for an honest
 *   client: its sync step 2 repeated clocks the server collected or holds
 *   elsewhere since, an edit raced its own offline comments, or it posted
 *   faster than the server's rate. They pause as `transient` and retry on
 *   their own at most
 *   {@link TRANSIENT_RETRY_TRIES} times (2 s doubling, 30 s cap), counted
 *   across syncs (the refusal comes right after each sync) until a
 *   `SYNC_STABLE`, then wait for the person. Five tries stay well under
 *   Throttle's 15 connections a minute.
 * - The driver (P4.4b) must also keep a minimum delay between dials: a
 *   server that accepts and then drops at once moves Online → Connecting
 *   with no refusal, and `attempt` resets on every SYNCED, so without a
 *   floor that loop would redial as fast as the socket opens.
 * - An event a state has no row for leaves it unchanged (the same object),
 *   so a late provider event can never move a document the user already
 *   took Local.
 */

/** Why a live document's sync is paused (§5.5 "Paused" rows). */
export type PausedReason =
  | "too_large"
  | "update_needed"
  | "busy"
  | "refused"
  | "comments_full"
  | "transient";

/** Why a share ended (§5.5 "Ended" rows; `not_found` is a failed join). */
export type EndedReason = "stopped" | "link_reset" | "expired" | "not_found";

/** A live document's connection (§6.1's `Live` sub-states). */
export type Connection = "connecting" | "online" | "offline";

export type SyncState =
  /** `shareFailed`: the last share attempt published nothing (§5.5 "Share failed"). */
  | { kind: "local"; shareFailed: boolean }
  | { kind: "sharing" }
  /**
   * Opening a link, before the first sync. `connection` and `attempt` back
   * off like Live's; nothing is stored for it (no `remotes` row yet).
   */
  | { kind: "joining"; connection: "connecting" | "offline"; attempt: number }
  /**
   * `attempt` counts tries since the last sync, for {@link retryDelayMs}.
   * `transientTries`: `transient` refusals in a row, kept across syncs
   * until `SYNC_STABLE`.
   */
  | {
      kind: "live";
      connection: Connection;
      attempt: number;
      transientTries?: number;
    }
  | {
      kind: "paused";
      reason: PausedReason;
      attempt: number;
      /** `too_large`: the document's size and the server's cap, in bytes. */
      size?: { bytes: number; limit: number };
      /**
       * Refused before the first sync of a join: no `remotes` row exists,
       * so nothing is persisted, and resuming goes back to Joining.
       */
      joining?: true;
      /**
       * `transient` refusals carried through another pause (busy, …),
       * so alternating refusals still reach {@link TRANSIENT_RETRY_TRIES}.
       */
      transientTries?: number;
    }
  /** `forkedEdits`: offline edits made before the role changed went to a Local copy. */
  | { kind: "view_only"; forkedEdits: boolean }
  | { kind: "ended"; reason: EndedReason }
  | { kind: "removed" }
  /**
   * The server turned sharing off (`/api/info`): detached, no auto-retry.
   * `resume` is the state it was in, restored when sharing comes back and
   * persisted meanwhile, so a pause or a view-only role is never lost.
   */
  | { kind: "shares_off"; resume: ResumableState };

export type SyncKind = SyncState["kind"];

/** The states `shares_off` can come from and go back to. */
export type ResumableState = Extract<
  SyncState,
  { kind: "live" | "paused" | "view_only" }
>;

/**
 * Why the server refused a connection or a change: the server's reason
 * strings (`lib/sharing`, Hocus close reasons) plus what the client sees
 * itself (`1009`, a frame over the server's message size).
 */
export type RefusalReason =
  | "document_too_large"
  | "1009"
  | "client_outdated"
  | "schema_rejected"
  | "rate_limited"
  | "share_unavailable"
  | "server_busy"
  | "comments_full"
  | "update_overlap"
  | "comments_unresolved"
  | "comment_rate"
  | "sharing_stopped"
  | "link_reset"
  | "expired"
  | "removed"
  | "not_found";

export type SyncEvent =
  | { type: "SHARE_CONFIRMED" }
  | { type: "SHARE_COMMITTED" }
  | { type: "SHARE_FAILED" }
  | { type: "SHARE_CANCELLED" }
  | { type: "APP_RESTART" }
  | { type: "SHARE_AGAIN" }
  | { type: "SYNCED"; role: "edit" | "view" }
  /**
   * Synced and unrefused for {@link SYNC_STABLE_MS}: clears `transientTries`.
   * The sync driver sends it from its stable timer (`sync-driver.ts`).
   */
  | { type: "SYNC_STABLE" }
  | { type: "SOCKET_DOWN" }
  | { type: "GRACE_ELAPSED" }
  | { type: "NAV_OFFLINE" }
  | { type: "CAPTIVE" }
  | { type: "NAV_ONLINE" }
  | { type: "RETRY_NOW" }
  | { type: "BACKOFF_TICK" }
  /** `reason` is untrusted text from the server; unknown values pause as refused. */
  | { type: "REFUSED"; reason: string; size?: { bytes: number; limit: number } }
  | { type: "ROLE_VIEW"; forkedEdits: boolean }
  | { type: "FEATURES"; shares: boolean }
  | { type: "APP_VERSION_CHANGED" }
  | { type: "SIZE_BELOW_LIMIT" }
  | { type: "STOP_SHARING" }
  | { type: "STOP_SYNCING_HERE" }
  | { type: "KEEP_AS_LOCAL" }
  /** The person gave up on a join (Cancel, or closed the window). */
  | { type: "JOIN_CANCELLED" };

export const LOCAL: SyncState = { kind: "local", shareFailed: false };

/** A document opened from a link (`tinydocy://`, Open Link…). */
export const JOINING: SyncState = {
  kind: "joining",
  connection: "connecting",
  attempt: 0,
};

const CONNECTING: SyncState = {
  kind: "live",
  connection: "connecting",
  attempt: 0,
};

/** What a refusal does, by reason. */
type Refusal =
  | { to: "paused"; reason: PausedReason }
  | { to: "ended"; reason: EndedReason }
  | { to: "removed" };

const REFUSALS: Readonly<Record<RefusalReason, Refusal>> = {
  document_too_large: { to: "paused", reason: "too_large" },
  "1009": { to: "paused", reason: "too_large" },
  client_outdated: { to: "paused", reason: "update_needed" },
  schema_rejected: { to: "paused", reason: "refused" },
  rate_limited: { to: "paused", reason: "busy" },
  share_unavailable: { to: "paused", reason: "busy" },
  // Over the server's memory budget (`HOCUS_MAX_LOADED_DOC_BYTES`).
  server_busy: { to: "paused", reason: "busy" },
  comments_full: { to: "paused", reason: "comments_full" },
  update_overlap: { to: "paused", reason: "transient" },
  comments_unresolved: { to: "paused", reason: "transient" },
  comment_rate: { to: "paused", reason: "transient" },
  sharing_stopped: { to: "ended", reason: "stopped" },
  link_reset: { to: "ended", reason: "link_reset" },
  expired: { to: "ended", reason: "expired" },
  not_found: { to: "ended", reason: "not_found" },
  removed: { to: "removed" },
};

/** The refusal a server reason maps to; unknown text pauses as refused. */
export function refusalOf(reason: string): Refusal {
  return Object.hasOwn(REFUSALS, reason)
    ? REFUSALS[reason as RefusalReason]
    : { to: "paused", reason: "refused" };
}

function refuse(
  state: Extract<
    SyncState,
    { kind: "joining" | "live" | "paused" | "view_only" }
  >,
  event: Extract<SyncEvent, { type: "REFUSED" }>,
): SyncState {
  const refusal = refusalOf(event.reason);
  if (refusal.to === "removed") return { kind: "removed" };
  if (refusal.to === "ended") return { kind: "ended", reason: refusal.reason };
  // A view-only document has nothing to push: only an end moves it.
  if (state.kind === "view_only") return state;
  // Transient refusals count across syncs: the refusal follows each sync.
  const attempt =
    refusal.reason === "transient"
      ? transientTriesOf(state) + 1
      : state.attempt + 1;
  const joining =
    state.kind === "joining" || (state.kind === "paused" && state.joining);
  // Another refusal keeps the transient count it interrupts.
  const carried = refusal.reason === "transient" ? 0 : transientTriesOf(state);
  return {
    kind: "paused",
    reason: refusal.reason,
    attempt,
    ...(carried > 0 ? { transientTries: carried } : {}),
    ...(refusal.reason === "too_large" && event.size
      ? { size: event.size }
      : {}),
    ...(joining ? { joining: true as const } : {}),
  };
}

/** The `transient` refusals in a row so far. */
function transientTriesOf(
  state: Extract<SyncState, { kind: "joining" | "live" | "paused" }>,
): number {
  if (state.kind === "live") return state.transientTries ?? 0;
  if (state.kind === "paused")
    return state.reason === "transient"
      ? state.attempt
      : (state.transientTries ?? 0);
  return 0;
}

/** A Live state that keeps `from`'s transient retry count. */
function live(
  from: Extract<SyncState, { kind: "live" }>,
  connection: Connection,
  attempt: number,
): Extract<SyncState, { kind: "live" }> {
  return from.transientTries
    ? { kind: "live", connection, attempt, transientTries: from.transientTries }
    : { kind: "live", connection, attempt };
}

/** Sharing turned off: detach, keeping the state to come back to. */
const sharesOff = (state: ResumableState): SyncState => ({
  kind: "shares_off",
  resume: state,
});

/** Where `resume` goes back to: a live one redials (it was detached). */
function resumeFrom(state: ResumableState): SyncState {
  return state.kind === "live"
    ? { kind: "live", connection: "connecting", attempt: state.attempt }
    : state;
}

/** Events a paused document leaves on, by reason (§6.1 `Paused --> Live`). */
const RESUMES: Readonly<Record<PausedReason, ReadonlySet<SyncEvent["type"]>>> =
  {
    busy: new Set(["BACKOFF_TICK", "RETRY_NOW"]),
    too_large: new Set(["SIZE_BELOW_LIMIT"]),
    update_needed: new Set(["APP_VERSION_CHANGED"]),
    // Unknown refusals are never retried on their own; a new build may fix it.
    refused: new Set(["APP_VERSION_CHANGED"]),
    // Recovery is Retry after deleting comments (comments design §7.3).
    comments_full: new Set(["RETRY_NOW"]),
    // Transient: backs off on its own a few times, then waits for Retry.
    transient: new Set(["BACKOFF_TICK", "RETRY_NOW"]),
  };

export function reduceSync(state: SyncState, event: SyncEvent): SyncState {
  switch (state.kind) {
    case "local":
      return event.type === "SHARE_CONFIRMED" ? { kind: "sharing" } : state;

    case "sharing":
      switch (event.type) {
        case "SHARE_COMMITTED":
          return CONNECTING;
        case "SHARE_FAILED":
          return { kind: "local", shareFailed: true };
        case "SHARE_CANCELLED":
        case "APP_RESTART":
          // Nothing was published: the link only exists once committed.
          return LOCAL;
        default:
          return state;
      }

    case "joining":
      return reduceJoining(state, event);

    case "live":
      return reduceLive(state, event);

    case "paused":
      if (event.type === "REFUSED") return refuse(state, event);
      if (state.joining) {
        // Nothing joined yet: Cancel gives up, and a resume retries the join.
        if (event.type === "JOIN_CANCELLED") return LOCAL;
        return RESUMES[state.reason].has(event.type)
          ? {
              kind: "joining",
              connection: "connecting",
              attempt: state.attempt,
            }
          : state;
      }
      if (event.type === "FEATURES" && !event.shares) return sharesOff(state);
      if (event.type === "STOP_SHARING" || event.type === "STOP_SYNCING_HERE")
        return LOCAL;
      if (event.type === "ROLE_VIEW")
        return { kind: "view_only", forkedEdits: event.forkedEdits };
      if (!RESUMES[state.reason].has(event.type)) return state;
      if (state.reason === "transient") {
        // Past its tries it waits for the person, whatever the driver does.
        if (event.type === "BACKOFF_TICK" && !retriesOnItsOwn(state))
          return state;
        // The person's Retry starts the count over.
        return event.type === "RETRY_NOW"
          ? { kind: "live", connection: "connecting", attempt: 0 }
          : {
              kind: "live",
              connection: "connecting",
              attempt: 0,
              transientTries: state.attempt,
            };
      }
      return state.transientTries
        ? {
            kind: "live",
            connection: "connecting",
            attempt: state.attempt,
            transientTries: state.transientTries,
          }
        : { kind: "live", connection: "connecting", attempt: state.attempt };

    case "view_only":
      switch (event.type) {
        case "REFUSED":
          return refuse(state, event);
        case "STOP_SYNCING_HERE":
        case "STOP_SHARING":
          return LOCAL;
        case "FEATURES":
          return event.shares ? state : sharesOff(state);
        default:
          return state;
      }

    case "ended":
      if (event.type === "KEEP_AS_LOCAL") return LOCAL;
      if (event.type === "SHARE_AGAIN") return { kind: "sharing" };
      return state;

    case "removed":
      // Never Share again (§5.5): the operator removed it.
      return event.type === "KEEP_AS_LOCAL" ? LOCAL : state;

    case "shares_off":
      if (event.type === "FEATURES" && event.shares)
        return resumeFrom(state.resume);
      if (event.type === "STOP_SHARING" || event.type === "STOP_SYNCING_HERE")
        return LOCAL;
      return state;
  }
}

function reduceJoining(
  state: Extract<SyncState, { kind: "joining" }>,
  event: SyncEvent,
): SyncState {
  switch (event.type) {
    case "SYNCED":
      return event.role === "view"
        ? { kind: "view_only", forkedEdits: false }
        : { kind: "live", connection: "online", attempt: 0 };
    case "REFUSED":
      return refuse(state, event);
    case "GRACE_ELAPSED":
    case "CAPTIVE":
    case "NAV_OFFLINE":
      return state.connection === "connecting"
        ? { kind: "joining", connection: "offline", attempt: state.attempt + 1 }
        : state;
    case "SOCKET_DOWN":
      // Dropped before the first sync: count it, so the redial backs off.
      return {
        kind: "joining",
        connection: "offline",
        attempt: state.attempt + 1,
      };
    case "NAV_ONLINE":
    case "RETRY_NOW":
    case "BACKOFF_TICK":
      return state.connection === "offline"
        ? { kind: "joining", connection: "connecting", attempt: state.attempt }
        : state;
    case "JOIN_CANCELLED":
      return LOCAL;
    default:
      return state;
  }
}

function reduceLive(
  state: Extract<SyncState, { kind: "live" }>,
  event: SyncEvent,
): SyncState {
  switch (event.type) {
    case "SYNCED":
      if (event.role === "view")
        return { kind: "view_only", forkedEdits: false };
      return state.connection === "online" && state.attempt === 0
        ? state
        : live(state, "online", 0);
    case "SYNC_STABLE":
      return state.transientTries
        ? { kind: "live", connection: state.connection, attempt: state.attempt }
        : state;
    case "SOCKET_DOWN":
      return state.connection === "online"
        ? live(state, "connecting", state.attempt)
        : state;
    case "GRACE_ELAPSED":
    case "CAPTIVE":
      return state.connection === "connecting"
        ? live(state, "offline", state.attempt + 1)
        : state;
    case "NAV_OFFLINE":
      // The OS knows before the socket does: go Offline from either.
      return state.connection === "offline"
        ? state
        : live(state, "offline", state.attempt + 1);
    case "NAV_ONLINE":
    case "RETRY_NOW":
    case "BACKOFF_TICK":
      return state.connection === "offline"
        ? live(state, "connecting", state.attempt)
        : state;
    case "REFUSED":
      return refuse(state, event);
    case "ROLE_VIEW":
      return { kind: "view_only", forkedEdits: event.forkedEdits };
    case "FEATURES":
      return event.shares ? state : sharesOff(state);
    case "STOP_SHARING":
    case "STOP_SYNCING_HERE":
      return LOCAL;
    default:
      return state;
  }
}

/** Backoff (§6.1): 2 s base, doubling per attempt, 5 min cap, then ±50%. */
export const RETRY_BASE_MS = 2_000;
export const RETRY_CAP_MS = 5 * 60_000;
export const RETRY_JITTER = 0.5;

/**
 * How long to wait before try `attempt` (1 for the first retry). `random`
 * is `Math.random`-shaped and injected, so tests pin it; the result spreads
 * clients that dropped together (a server restart) across the window.
 */
export function retryDelayMs(
  attempt: number,
  random: () => number,
  cap = RETRY_CAP_MS,
): number {
  const steps = Math.max(0, Math.min(attempt - 1, 30));
  const base = Math.min(RETRY_BASE_MS * 2 ** steps, cap);
  const jitter = 1 + RETRY_JITTER * (2 * random() - 1);
  return Math.round(base * jitter);
}

/**
 * How long a document stays synced without a close before the driver
 * sends `SYNC_STABLE` (the web share session's `STABLE_SYNC_MS`).
 */
export const SYNC_STABLE_MS = 30_000;

/** Automatic retries of a `transient` pause before it waits for Retry. */
export const TRANSIENT_RETRY_TRIES = 5;
/** The backoff cap for `transient`: an honest client recovers fast. */
export const TRANSIENT_RETRY_CAP_MS = 30_000;

/** How long the driver waits before its `BACKOFF_TICK` in `state`. */
export function retryDelayFor(state: SyncState, random: () => number): number {
  if (state.kind === "paused" && state.reason === "transient")
    return retryDelayMs(state.attempt, random, TRANSIENT_RETRY_CAP_MS);
  return "attempt" in state ? retryDelayMs(state.attempt, random) : 0;
}

/**
 * Whether the driver should schedule a `BACKOFF_TICK` in this state. Only
 * Offline, Paused(busy) and the first {@link TRANSIENT_RETRY_TRIES} of
 * Paused(transient) retry on their own; every other refusal waits for
 * the person or a new build.
 */
export function retriesOnItsOwn(state: SyncState): boolean {
  return (
    ((state.kind === "live" || state.kind === "joining") &&
      state.connection === "offline") ||
    (state.kind === "paused" && state.reason === "busy") ||
    (state.kind === "paused" &&
      state.reason === "transient" &&
      state.attempt <= TRANSIENT_RETRY_TRIES)
  );
}

/** What `remotes.status` stores (format 3). */
export type RemoteStatus =
  | "live"
  | "paused"
  | "view_only"
  | "ended"
  | "removed";

/** The `remotes` columns a sync state persists (§6.1 "Paused reasons persist"). */
export type PersistedRemote = {
  status: RemoteStatus;
  statusReason: PausedReason | EndedReason | null;
};

/**
 * Still waiting for a join's first sync: Joining, or paused before it
 * (P4.5). Cancel gives such a join up (`JOIN_CANCELLED`).
 */
export function isJoining(state: SyncState): boolean {
  return (
    state.kind === "joining" ||
    (state.kind === "paused" && state.joining === true)
  );
}

/**
 * What to store for a state, or null when the document has no remote row
 * (Local; Sharing, whose row is written only once the share commits; a
 * join not synced yet, paused or not). Busy is stored as live: a restart
 * may redial it. `shares_off` stores the state it will go back to.
 */
export function persistedRemote(state: SyncState): PersistedRemote | null {
  switch (state.kind) {
    case "local":
    case "sharing":
    case "joining":
      return null;
    case "live":
      return { status: "live", statusReason: null };
    case "shares_off":
      return persistedRemote(state.resume);
    case "paused":
      if (state.joining) return null;
      // Transient pauses redial after a restart.
      return state.reason === "busy" || state.reason === "transient"
        ? { status: "live", statusReason: null }
        : { status: "paused", statusReason: state.reason };
    case "view_only":
      return { status: "view_only", statusReason: null };
    case "ended":
      return { status: "ended", statusReason: state.reason };
    case "removed":
      return { status: "removed", statusReason: null };
  }
}

const PAUSED_REASONS: ReadonlySet<string> = new Set<PausedReason>([
  "too_large",
  "update_needed",
  "refused",
  "comments_full",
]);
const ENDED_REASONS: ReadonlySet<string> = new Set<EndedReason>([
  "stopped",
  "link_reset",
  "expired",
  "not_found",
]);

/**
 * The state a document opens in from its stored `remotes` row, or Local
 * without one. A row this build can't read pauses as refused rather than
 * dialling the server.
 */
export function syncStateFromRemote(
  row: { status: string; statusReason: string | null } | null,
): SyncState {
  if (row === null) return LOCAL;
  switch (row.status) {
    case "pending":
      // A share that never committed: main stops and deletes it at start.
      // Nothing was published, so the document is Local.
      return LOCAL;
    case "live":
      return CONNECTING;
    case "view_only":
      return { kind: "view_only", forkedEdits: false };
    case "removed":
      return { kind: "removed" };
    case "ended":
      return ENDED_REASONS.has(row.statusReason ?? "")
        ? { kind: "ended", reason: row.statusReason as EndedReason }
        : { kind: "ended", reason: "stopped" };
    case "paused":
      return PAUSED_REASONS.has(row.statusReason ?? "")
        ? {
            kind: "paused",
            reason: row.statusReason as PausedReason,
            attempt: 0,
          }
        : { kind: "paused", reason: "refused", attempt: 0 };
    default:
      return { kind: "paused", reason: "refused", attempt: 0 };
  }
}

/** Whether the document holds a connection to the server in this state. */
export function wantsConnection(state: SyncState): boolean {
  return (
    state.kind === "view_only" ||
    ((state.kind === "live" || state.kind === "joining") &&
      state.connection !== "offline")
  );
}

// ── Editability (§6.1, highest priority first) ─────────────────────────

/** The document-level read-only reasons, in priority order. */
export const READ_ONLY_PRIORITY = [
  "library_too_new",
  "doc_too_new",
  "unrepairable",
  "view_only",
] as const;

export type DocReadOnlyReason = (typeof READ_ONLY_PRIORITY)[number];

export type EditabilityFlags = {
  /** The worker's `format_version` guard. */
  libraryTooNew: boolean;
  /** `docs.schema` > `DOC_SCHEMA`, or the schema guard's `outdated`. */
  docTooNew: boolean;
  /** The schema guard could not repair the document. */
  unrepairable: boolean;
};

/** Why the document can't be edited, or null. View-only comes from sync. */
export function readOnlyReasonOf(
  flags: EditabilityFlags,
  sync: SyncState,
): DocReadOnlyReason | null {
  if (flags.libraryTooNew) return "library_too_new";
  if (flags.docTooNew) return "doc_too_new";
  if (flags.unrepairable) return "unrepairable";
  if (sync.kind === "view_only") return "view_only";
  return null;
}

// ── App health (§6.1: not a document state) ────────────────────────────

export type AppHealth = {
  backupsFailing: boolean;
  libraryUnavailable: boolean;
  /** More than {@link SAVING_BEHIND_BYTES} not yet acknowledged. */
  savingBehind: boolean;
  /** A failed append is being retried (details spec §1 rule 3). */
  cantSave: boolean;
};

export const SAVING_BEHIND_BYTES = 4 * 1024 * 1024;

export const HEALTHY: AppHealth = {
  backupsFailing: false,
  libraryUnavailable: false,
  savingBehind: false,
  cantSave: false,
};

/** Whether anything in app health needs the ⚠ on the chip. */
export function healthWarns(health: AppHealth): boolean {
  return (
    health.backupsFailing ||
    health.libraryUnavailable ||
    health.savingBehind ||
    health.cantSave
  );
}
