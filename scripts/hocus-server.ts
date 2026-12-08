import { dirname, join, resolve } from "node:path";

import { Hocuspocus, type onAuthenticatePayload } from "@hocuspocus/server";

import { createSqlitePersistence } from "../lib/hocus-persistence";
import { CLIENT_SCHEMA } from "../lib/schema-version";
import { logAbuseEvent } from "../lib/security/abuse-log";
import {
  bootstrapDocumentActivityTable,
  countNonSystemDocuments,
  documentExists,
  isTombstoned,
  storedDocumentBytes,
  upsertDocumentActivity,
} from "../lib/security/activity-store";
import { getPinnedClientIp, pinClientIp } from "../lib/security/client-ip";
import {
  clientOutdatedRefusal,
  createClientSchemaCounter,
  effectiveMinClientSchema,
  isClientOutdated,
  isGateExempt,
  SCHEMA_FLOOR,
  shouldDropOutdatedFrame,
} from "../lib/security/client-schema-gate";
import {
  HOCUS_COMMENT_RATES,
  HOCUS_COMMENTS,
} from "../lib/security/comments-config";
import {
  isSystemDocumentId,
  isValidWsDocumentName,
} from "../lib/security/doc-id-validator";
import { HOCUS_ROOT_ALLOWLIST } from "../lib/security/doc-roots";
import { BROADCAST_FLUSH_OPTIONS } from "../lib/security/editor-root-sweep";
import {
  HOCUS_ALLOW_ISOLATED_TABS_DOCS,
  HOCUS_ALLOWED_ORIGINS,
  HOCUS_AUTH_TIMEOUT_MS,
  HOCUS_BACKPRESSURE_LIMIT_BYTES,
  HOCUS_HOST,
  HOCUS_MAX_LOADED_DOC_BYTES,
  HOCUS_MAX_PAYLOAD_BYTES,
  HOCUS_MIN_CLIENT_SCHEMA,
  HOCUS_TABLE_FILL_ON_LOAD,
  HTTP_MUTATION_RATE_LIMIT_PER_MINUTE,
  LARGEST_DOC_CAP_BYTES,
  MAX_AWARENESS_STATE_BYTES,
  MAX_DOC_SIZE_BYTES,
  MAX_WS_SOCKETS,
  sizeConfigWarnings,
  WS_SOCKETS_PER_IP,
  WS_UPGRADE_RATE_LIMIT_PER_MINUTE,
} from "../lib/security/guardrail-config";
import { guardrailRefusal } from "../lib/security/guardrail-refusal";
import { startAdminListener } from "../lib/security/hocus-admin";
import { createHocusDeleteRoute } from "../lib/security/hocus-delete-route";
import { DocumentGuard } from "../lib/security/hocus-document-guard";
import {
  HOCUS_MESSAGE_AUTH,
  readFrameHeader,
} from "../lib/security/hocus-frame";
import { createHocusHttpRoutes } from "../lib/security/hocus-http-routes";
import { buildHocusServerExtensions } from "../lib/security/hocus-server-extensions";
import { withoutPendingSyncStep2 } from "../lib/security/sync-step2-pending";
import { createWsGuardrails } from "../lib/security/ws-guardrails";
import { createSocketGate } from "../lib/security/ws-socket-gate";
import {
  deleteShareComment,
  isOperatorContext,
} from "../lib/sharing/share-comment-takedown";
import {
  HOCUS_ASSETS,
  HOCUS_DELETE_ROUTE,
  HOCUS_SHARES,
  SHARE_THROTTLE_BAN_MINUTES,
  SHARE_THROTTLE_MAX_ATTEMPTS,
  SHARE_THROTTLE_WINDOW_SECONDS,
} from "../lib/sharing/share-config";
import { isShareNamespace } from "../lib/sharing/share-name";
import { createShareServer } from "../lib/sharing/share-server";
import { getSqliteDbPath } from "../lib/sqlite-db-path";
import { openSqlite } from "../lib/sqlite-open";
import { createLoadFill } from "../lib/table-fill-load";
import { migrateLegacyMarks } from "../lib/yjs-mark-migration";
import packageJson from "../package.json";

/** Upper bound for flushing and unloading open documents on SIGINT/SIGTERM. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

/**
 * `1` rewrites stored legacy highlight colours to tokens on load. Leave it
 * off until release N tabs are gone: N's popover compares raw values, so a
 * rewritten highlight shows no pressed swatch there.
 */
const REWRITE_LEGACY_HIGHLIGHTS =
  process.env.HOCUS_REWRITE_LEGACY_HIGHLIGHTS?.trim() === "1";

/** The gate's minimum: the env can raise `SCHEMA_FLOOR`, never lower it. */
const MIN_CLIENT_SCHEMA = effectiveMinClientSchema(HOCUS_MIN_CLIENT_SCHEMA);

type SocketData = {
  request: Request;
  ip: string;
  connection?: ReturnType<Hocuspocus["handleConnection"]>;
  authTimer?: ReturnType<typeof setTimeout>;
  /**
   * The socket URL's `schema` is below `MIN_CLIENT_SCHEMA`, so every
   * gated document on it is refused. Judged once at upgrade (the URL cannot
   * change) and freed with the socket.
   */
  outdated: boolean;
};

function getPort(): number {
  const raw = process.env.HOCUS_PORT?.trim();
  if (!raw) return 1234;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 1234;
  return parsed;
}

if (process.env.NODE_ENV === "production") {
  if (process.env.NEXT_PUBLIC_HOCUS_URL?.startsWith("ws://")) {
    throw new Error("Production requires wss:// for NEXT_PUBLIC_HOCUS_URL");
  }
  if (HOCUS_ALLOW_ISOLATED_TABS_DOCS) {
    throw new Error(
      "HOCUS_ALLOW_ISOLATED_TABS_DOCS is a test-only flag; unset it in production",
    );
  }
  if (HOCUS_ALLOWED_ORIGINS.length === 0) {
    console.warn(
      "[hocus] HOCUS_ALLOWED_ORIGINS is empty: any website can open sockets",
    );
  }
}

for (const warning of sizeConfigWarnings({
  largestDocCapBytes: LARGEST_DOC_CAP_BYTES,
  maxPayloadBytes: HOCUS_MAX_PAYLOAD_BYTES,
  maxLoadedBytes: HOCUS_MAX_LOADED_DOC_BYTES,
}))
  console.warn(`[hocus] ${warning}`);

const guardrails = createWsGuardrails();
const socketGate = createSocketGate({
  socketsPerIp: WS_SOCKETS_PER_IP,
  maxSockets: MAX_WS_SOCKETS,
  upgradesPerMinute: WS_UPGRADE_RATE_LIMIT_PER_MINUTE,
  allowedOrigins: HOCUS_ALLOWED_ORIGINS,
});
const clientSchemaCounter = createClientSchemaCounter();
// Ragged tables filled on load (#423): fills, skips and failures logged.
const loadFill = createLoadFill({
  info: (message) => console.info(message),
  event: logAbuseEvent,
});
const db = openSqlite();
bootstrapDocumentActivityTable(db);
/**
 * The share server (P4.2a–d), dark by default: with `HOCUS_SHARES=off` it is
 * never created, so no `shares` table, no `onAuthenticate` hook, `share:*`
 * names refused as before and the share endpoints answering 404.
 */
const shares =
  HOCUS_SHARES === "off"
    ? null
    : createShareServer({
        db,
        mode: HOCUS_SHARES,
        minClientSchema: MIN_CLIENT_SCHEMA,
        serverSchema: CLIENT_SCHEMA,
        serverVersion: packageJson.version,
        maxDocBytes: MAX_DOC_SIZE_BYTES,
        maxFrameBytes: HOCUS_MAX_PAYLOAD_BYTES,
        commentsMode: HOCUS_COMMENTS,
        mutationsPerMinute: HTTP_MUTATION_RATE_LIMIT_PER_MINUTE,
        // `hocuspocus` is assigned below, before any request can arrive.
        closeDocument: (name) => hocuspocus.closeConnections(name),
        // Share assets (P4.4d-1), dark unless `HOCUS_ASSETS` is set.
        assets: {
          mode: HOCUS_ASSETS,
          dir: join(dirname(getSqliteDbPath()), "assets"),
          broadcast: (name, payload) =>
            hocuspocus.documents.get(name)?.broadcastStateless(payload),
        },
        loadedDocumentNames: (): Iterable<string> =>
          hocuspocus.documents.keys(),
        dataDir: dirname(resolve(getSqliteDbPath())),
      });
const isShareDocument = (name: string) =>
  shares !== null && isShareNamespace(name);
const routeHttp = createHocusHttpRoutes({
  shares: shares?.http ?? null,
  deleteDocument: HOCUS_DELETE_ROUTE ? createHocusDeleteRoute({ db }) : null,
});

const documentGuard = new DocumentGuard({
  maxDocumentBytes: guardrails.maxDocumentBytes,
  maxAwarenessStateBytes: MAX_AWARENESS_STATE_BYTES,
  rootAllowlist: HOCUS_ROOT_ALLOWLIST,
  comments: HOCUS_COMMENTS,
  commentRates: HOCUS_COMMENT_RATES,
  isDeletedDocument: (name) => isTombstoned(db, name),
  // The memory budget (0: none); shares count and are refused like any other.
  maxLoadedBytes: HOCUS_MAX_LOADED_DOC_BYTES,
  storedBytes: (name) => storedDocumentBytes(db, name),
});

const persistence = createSqlitePersistence(db, {
  canStore(documentName, sizeBytes) {
    if (isTombstoned(db, documentName)) {
      return { allowed: false, reason: "document_deleted" };
    }
    const decision = guardrails.canStoreDocument(documentName, sizeBytes);
    if (!decision.allowed) {
      logAbuseEvent("document_store_rejected", {
        documentName,
        sizeBytes,
        reason: decision.reason,
      });
    }
    return decision;
  },
  onStored(documentName, sizeBytes) {
    documentGuard.recordStored(documentName, sizeBytes);
    // Shares never get activity rows: the sandbox retention purge must not
    // tombstone them; they expire on their own clock.
    if (isShareDocument(documentName)) {
      shares?.recordStored(documentName, sizeBytes);
    } else if (!isSystemDocumentId(documentName)) {
      upsertDocumentActivity(db, documentName, sizeBytes);
    }
  },
});

const hocuspocus: Hocuspocus = new Hocuspocus({
  // No early flush: the root sweep must reach clients with the update it fixes.
  ...BROADCAST_FLUSH_OPTIONS,
  extensions: [
    ...buildHocusServerExtensions(persistence, documentGuard, {
      onBan: (): void => shares?.alerts.count("bans"),
      shares: shares
        ? {
            isShareDocument,
            maxAttempts: SHARE_THROTTLE_MAX_ATTEMPTS,
            windowSeconds: SHARE_THROTTLE_WINDOW_SECONDS,
            banMinutes: SHARE_THROTTLE_BAN_MINUTES,
          }
        : undefined,
    }),
    ...(shares ? [shares.awareness] : []),
  ],
  // Checks only: a connection counts once it is established (`connected`),
  // so attempts whose document load fails never leak a slot.
  async onConnect({ requestHeaders, requestParameters, documentName }) {
    // Shares check their row and token before any state (onAuthenticate),
    // so their tombstones never answer `document_deleted` here.
    if (isShareDocument(documentName)) {
      shares?.checkConnect(documentName, requestHeaders, requestParameters);
      return;
    }
    const ip = getPinnedClientIp(requestHeaders);
    // Also when the document is still in memory (onLoadDocument is skipped),
    // so a reconnecting offline copy cannot reach a deleted document.
    if (isTombstoned(db, documentName)) {
      throw guardrailRefusal("document_deleted", { ip, documentName });
    }
    // Outdated bundles must not write with a schema the server no longer
    // accepts. Not abuse: counted in the aggregate, never logged per attempt.
    if (!isGateExempt(documentName)) {
      const outdated = isClientOutdated(
        requestParameters.get("schema"),
        MIN_CLIENT_SCHEMA,
      );
      clientSchemaCounter.record(requestParameters, outdated);
      if (outdated) throw clientOutdatedRefusal();
    }
    const decision = guardrails.canConnect(ip);
    if (!decision.allowed) {
      throw guardrailRefusal(decision.reason, { ip, documentName });
    }
  },
  async connected(payload) {
    if (isShareDocument(payload.documentName)) shares?.onConnected(payload);
    else guardrails.onConnected(getPinnedClientIp(payload.requestHeaders));
  },
  async onDisconnect({ requestHeaders, documentName, context }) {
    // The operator's direct connections were never counted (`connected`).
    if (isOperatorContext(context)) return;
    const ip = getPinnedClientIp(requestHeaders);
    if (isShareDocument(documentName)) shares?.onDisconnect(ip);
    else guardrails.onDisconnect(ip);
  },
  ...(shares
    ? {
        async onAuthenticate(payload: onAuthenticatePayload) {
          // Other documents pass with any token, as before.
          if (!isShareNamespace(payload.documentName)) return;
          return shares.authenticate(payload);
        },
      }
    : {}),
  // Hocuspocus runs this once per document load (concurrent joiners share it).
  async onLoadDocument({ documentName, requestHeaders }) {
    // Never creates a share without its row; shares skip the sandbox caps.
    if (isShareDocument(documentName)) {
      shares?.checkLoad(documentName, requestHeaders);
      return;
    }
    const ip = getPinnedClientIp(requestHeaders);
    if (!isValidWsDocumentName(documentName)) {
      throw guardrailRefusal("invalid_document_name", {
        ip,
        documentName: documentName.slice(0, 80),
      });
    }
    if (isTombstoned(db, documentName)) {
      throw guardrailRefusal("document_deleted", { ip, documentName });
    }
    if (isSystemDocumentId(documentName) || documentExists(db, documentName)) {
      return;
    }
    const decision = guardrails.canCreateDocument(
      ip,
      countNonSystemDocuments(db),
    );
    if (!decision.allowed) {
      throw guardrailRefusal(decision.reason, { ip, documentName });
    }
  },
  // Runs once per load, after persistence applies the stored state and before
  // any client syncs; the rewrite is persisted through the normal store path.
  async afterLoadDocument({ document, documentName }) {
    const migrated = migrateLegacyMarks(document, {
      rewriteHighlights: REWRITE_LEGACY_HIGHLIGHTS,
    });
    if (migrated > 0) {
      console.info(
        `[hocus] migrated ${migrated} legacy mark range(s) in ${JSON.stringify(documentName)}`,
      );
    }
    // Ragged tables, filled once under the server's client id (#423). It
    // assumes this process is the document's only writer while it loads:
    // off by default with Redis (HOCUS_TABLE_FILL_ON_LOAD).
    // A throw is logged once per document and the document loads as stored.
    // The editor's schema loads with the first document holding a table.
    if (!HOCUS_TABLE_FILL_ON_LOAD) return;
    await loadFill(
      document,
      documentName,
      guardrails.maxDocumentBytes(documentName),
    );
  },
});

const server = Bun.serve<SocketData>({
  hostname: HOCUS_HOST,
  port: getPort(),
  fetch(request, server) {
    // Trust boundary: every hook (and Throttle) keys on the IP pinned here.
    const headers = new Headers(request.headers);
    const ip = pinClientIp(headers, server.requestIP(request)?.address);

    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const admission = socketGate.admit(ip, request.headers.get("origin"));
      if (!admission.allowed) {
        logAbuseEvent("ws_upgrade_rejected", {
          ip,
          reason: admission.reason,
          origin: request.headers.get("origin"),
        });
        return new Response(admission.reason, { status: admission.status });
      }
      const data: SocketData = {
        request: new Request(request.url, { headers }),
        ip,
        outdated: isClientOutdated(
          new URL(request.url).searchParams.get("schema"),
          MIN_CLIENT_SCHEMA,
        ),
      };
      if (server.upgrade(request, { data })) {
        socketGate.opened(ip);
        return undefined;
      }
    }

    const routed = routeHttp(request, ip);
    if (routed) return routed;

    // Any other plain HTTP is a health check: keep it out of search results.
    const noindex = { "X-Robots-Tag": "noindex, nofollow" };
    if (new URL(request.url).pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", {
        headers: { ...noindex, "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("ok", { headers: noindex });
  },
  websocket: {
    // Frames above this close with 1009 before Hocuspocus decodes them.
    maxPayloadLength: HOCUS_MAX_PAYLOAD_BYTES,
    backpressureLimit: HOCUS_BACKPRESSURE_LIMIT_BYTES,
    closeOnBackpressureLimit: true,
    open(ws) {
      // Sync step 2 leaves the server's pending structs out (#399 review).
      const socket = withoutPendingSyncStep2(ws, (name) =>
        hocuspocus.documents.get(name),
      );
      ws.data.connection = hocuspocus.handleConnection(socket, ws.data.request);
      // Sockets that never authenticate would otherwise stay open forever.
      // Only an Auth frame stops it: any other complete frame (junk, or
      // awareness queued before auth) leaves the timer running.
      ws.data.authTimer = setTimeout(() => {
        logAbuseEvent("ws_auth_timeout", { ip: ws.data.ip });
        ws.close(4408, "auth_timeout");
      }, HOCUS_AUTH_TIMEOUT_MS);
    },
    message(ws, message) {
      const frame =
        typeof message === "string" ? Buffer.from(message) : message;
      // Refused documents keep sending sync and awareness; queued unauthenticated,
      // they would reset the whole socket (tab list included) at 1,000 frames.
      // Only outdated sockets parse headers, so the hot path is unchanged.
      if (ws.data.outdated && shouldDropOutdatedFrame(frame)) return;
      if (
        ws.data.authTimer &&
        readFrameHeader(frame)?.messageType === HOCUS_MESSAGE_AUTH
      ) {
        clearTimeout(ws.data.authTimer);
        ws.data.authTimer = undefined;
      }
      ws.data.connection?.handleMessage(frame);
    },
    close(ws, code, reason) {
      clearTimeout(ws.data.authTimer);
      socketGate.closed(ws.data.ip);
      ws.data.connection?.handleClose({ code, reason });
    },
    // Pongs keep otherwise silent clients alive, as in @hocuspocus/server's Node Server.
    pong(ws) {
      ws.data.connection?.touch();
    },
  },
});

console.log(
  `[hocus] client schema gate: min=${MIN_CLIENT_SCHEMA} (floor ${SCHEMA_FLOOR}, env ${HOCUS_MIN_CLIENT_SCHEMA})`,
);
if (!HOCUS_TABLE_FILL_ON_LOAD)
  console.log(
    "[hocus] ragged table fill on load is off (HOCUS_TABLE_FILL_ON_LOAD; off by default with HOCUS_REDIS=1, which can run more than one writer per document) (#423)",
  );
console.log(`Hocuspocus listening on ws://${server.hostname}:${server.port}`);

/**
 * The operator socket (`share-admin delete-comment`, `ping`): a Unix socket
 * only, owner-only, token-checked, and only while shares are on. Any setup
 * problem is logged and Hocus keeps serving without it.
 */
const adminConfig = {
  socketPath: process.env.HOCUS_ADMIN_SOCKET,
  tokenFile: process.env.HOCUS_ADMIN_TOKEN_FILE,
};
const adminListener = shares
  ? await startAdminListener(adminConfig, {
      deleteComment: (shareId, threadId) =>
        deleteShareComment(hocuspocus, db, shareId, threadId),
    })
  : null;
if (!shares && adminConfig.socketPath?.trim())
  console.log("[hocus] admin socket off: sharing is off (HOCUS_SHARES)");

let shuttingDown = false;

/** Mirrors `Server.destroy()`: close sockets, flush debounced stores, wait for unload. */
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  server.stop();
  adminListener?.stop();
  hocuspocus.closeConnections();
  hocuspocus.flushPendingStores();

  const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS;
  while (hocuspocus.getDocumentsCount() > 0 && Date.now() < deadline) {
    await Bun.sleep(50);
  }

  await hocuspocus.hooks("onDestroy", { instance: hocuspocus });
  shares?.stop();
  db.close();
  clientSchemaCounter.stop();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// Test harnesses spawn the server with a stdin pipe and set this flag, so
// it shuts down when its parent dies, even by SIGKILL (no orphans). Off for
// `make dev` and PM2, whose stdin may be closed from the start.
if (process.env.HOCUS_EXIT_ON_STDIN_EOF === "1") {
  void (async () => {
    for await (const _ of Bun.stdin.stream()) {
      // The parent never writes; only the end of the stream matters.
    }
    await shutdown();
  })();
}
