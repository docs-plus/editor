/**
 * One document on a Hocus server, opened as any sandbox visitor opens it:
 * a HocuspocusProvider over WebSocket, with the client schema on the URL
 * and the Origin header a browser on the site would send. It never
 * reconnects: a refused document fails the seed instead of retrying,
 * because reconnect loops get an address banned by Throttle.
 */

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import type { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";

import { withClientVersion } from "@/lib/schema-version";
import {
  encodeSyncCheck,
  parseSyncChecked,
  syncCheckNonce,
} from "@/lib/sync/sync-check";

export type ProviderClass = typeof HocuspocusProvider;

/** A refusal or failure, with the server's reason when it gave one. */
export class SeedRefusal extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "SeedRefusal";
  }
}

/** What each refusal means for the operator. */
const EXPLAIN: Record<string, string> = {
  document_too_large:
    "the document is over the server's size cap (MAX_DOC_SIZE_BYTES); shorten it",
  document_deleted:
    "this document id was deleted on the server and can never come back; seed under another --namespace",
  schema_rejected:
    "the server refused a node or mark in the document; check the content against the sandbox schema",
  client_outdated:
    "the server wants a newer client schema than this checkout's; update the checkout",
  doc_creation_rate_limit_exceeded:
    "the server's new-document rate (DOC_CREATION_RATE_LIMIT per hour per address) is used up; re-run later, documents already written are kept",
  max_total_documents_exceeded:
    "the server holds MAX_TOTAL_DOCUMENTS documents already",
  ws_connection_limit_exceeded:
    "too many open connections from this address (WS_CONNECTION_LIMIT); close other tabs or wait",
  ws_origin_rejected:
    "the server refused the Origin header; pass the site's origin with --origin (it must be in HOCUS_ALLOWED_ORIGINS)",
  ws_upgrade_rate:
    "too many socket upgrades from this address (WS_UPGRADE_RATE_LIMIT); wait a minute and raise --interval-ms",
  ws_sockets_per_ip:
    "too many open sockets from this address (WS_SOCKETS_PER_IP)",
  ws_server_full: "the server has no sockets left (MAX_WS_SOCKETS)",
  throttled:
    "the server's Throttle refused the connection (too many attempts per minute); this address may be banned for HOCUS_THROTTLE_BAN_MINUTES; wait, then re-run with a larger --interval-ms",
  server_busy:
    "the server is over its memory budget (HOCUS_MAX_LOADED_DOC_BYTES); re-run later, documents already written are kept",
  update_overlap:
    "the server held part of this update already (a concurrent writer); re-run",
};

export function explainRefusal(reason: string): string {
  return EXPLAIN[reason] ?? "the server refused it";
}

function refusal(name: string, reason: string, detail?: string): SeedRefusal {
  return new SeedRefusal(
    reason,
    `${name}: refused (${reason}): ${detail ?? explainRefusal(reason)}`,
  );
}

/**
 * Why an upgrade was refused, asked once after a handshake failed: the
 * socket gate answers a refused upgrade with its reason as the body
 * (`ws_origin_rejected`, `ws_upgrade_rate`…), which a WebSocket never
 * shows. Null when the probe can't tell.
 */
export async function probeUpgrade(
  url: string,
  origin: string | undefined,
): Promise<string | null> {
  const target = new URL(url);
  target.protocol = target.protocol === "wss:" ? "https:" : "http:";
  const request = target.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve) => {
    const req = request(target, {
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": Buffer.from(
          crypto.getRandomValues(new Uint8Array(16)),
        ).toString("base64"),
        ...(origin ? { Origin: origin } : {}),
      },
      timeout: 5_000,
    });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      resolve(null);
    });
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () =>
        resolve(
          /^[a-z_]{3,64}$/.test(body.trim())
            ? body.trim()
            : `http_${res.statusCode}`,
        ),
      );
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end();
  });
}

/** A WebSocket class that sends `origin` as the Origin header (Bun). */
function socketWithOrigin(origin: string | undefined): typeof WebSocket {
  if (!origin) return WebSocket;
  return class extends WebSocket {
    constructor(url: string | URL) {
      // Bun's WebSocket takes headers; a browser's sends its page's origin.
      super(url, { headers: { Origin: origin } } as unknown as string[]);
    }
  };
}

export interface RemoteDoc {
  name: string;
  doc: Y.Doc;
  /**
   * Resolves once the server echoes a sync check sent now: it has applied
   * every update this connection sent before (`lib/sync/sync-check.ts`).
   */
  confirm(): Promise<void>;
  close(): void;
}

export interface OpenOptions {
  url: string;
  name: string;
  origin?: string;
  Provider: ProviderClass;
  timeoutMs?: number;
}

/** Opens `name` and resolves once the server's state has arrived. */
export async function openRemoteDoc({
  url,
  name,
  origin,
  Provider,
  timeoutMs = 15_000,
}: OpenOptions): Promise<RemoteDoc> {
  const doc = new Y.Doc();
  let failed: SeedRefusal | null = null;
  let opened = false;
  const failures = new Set<(error: SeedRefusal) => void>();
  const fail = (error: SeedRefusal) => {
    if (failed) return;
    failed = error;
    for (const listener of failures) listener(error);
  };

  const provider = new Provider({
    url: withClientVersion(url),
    name,
    document: doc,
    // No presence: the seed isn't a collaborator anyone should see.
    awareness: null,
    WebSocketPolyfill: socketWithOrigin(origin),
    maxAttempts: 1,
    onOpen: () => {
      opened = true;
    },
    // Throttle rejects with no reason, which Hocuspocus sends as `Forbidden`.
    onAuthenticationFailed: ({ reason }: { reason: string }) =>
      fail(
        refusal(
          name,
          reason === "Forbidden" ? "throttled" : reason || "refused",
        ),
      ),
    onClose: ({ event }: { event: { code?: number; reason?: string } }) => {
      if (event.reason) fail(refusal(name, event.reason));
      else if (!opened)
        void probeUpgrade(url, origin).then((reason) =>
          fail(
            reason
              ? refusal(name, reason)
              : new SeedRefusal(
                  "unreachable",
                  `${name}: couldn't connect to ${url} (code ${event.code ?? "?"})`,
                ),
          ),
        );
      else
        fail(
          new SeedRefusal(
            "closed",
            `${name}: the server closed the connection (code ${event.code ?? "?"})`,
          ),
        );
    },
  } as ConstructorParameters<ProviderClass>[0]);

  /** Resolves when `ready()` holds; rejects on a refusal or the timeout. */
  const until = (
    ready: () => boolean,
    what: string,
    listen: (done: () => void) => () => void,
  ) =>
    new Promise<void>((resolve, reject) => {
      if (failed) return reject(failed);
      if (ready()) return resolve();
      let stop = () => {};
      const finish = (error?: SeedRefusal) => {
        clearTimeout(timer);
        failures.delete(onFail);
        stop();
        if (error) reject(error);
        else resolve();
      };
      const onFail = (error: SeedRefusal) => finish(error);
      const timer = setTimeout(
        () =>
          finish(
            new SeedRefusal(
              "timeout",
              `${name}: timed out waiting for ${what}`,
            ),
          ),
        timeoutMs,
      );
      failures.add(onFail);
      stop = listen(() => {
        if (ready()) finish();
      });
    });

  const close = () => provider.destroy();
  try {
    await until(
      () => provider.isSynced,
      "the server's state",
      (check) => {
        provider.on("synced", check);
        return () => provider.off("synced", check);
      },
    );
  } catch (error) {
    close();
    throw error;
  }

  return {
    name,
    doc,
    close,
    async confirm() {
      const nonce = syncCheckNonce();
      let echoed = false;
      const onStateless = ({ payload }: { payload: string }) => {
        if (parseSyncChecked(payload) === nonce) echoed = true;
      };
      provider.on("stateless", onStateless);
      try {
        const done = until(
          () => echoed,
          "the server to confirm the write",
          (check) => {
            provider.on("stateless", check);
            return () => provider.off("stateless", check);
          },
        );
        provider.sendStateless(encodeSyncCheck(nonce));
        await done;
      } finally {
        provider.off("stateless", onStateless);
      }
    },
  };
}
