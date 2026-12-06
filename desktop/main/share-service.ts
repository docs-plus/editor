/**
 * Main's `ShareService` (plan §5.4, P4.4; details spec §8.2;
 * `lib/platform/share-service.ts`): the shared share client
 * (`lib/sharing/share-client.ts`, which the web library runs too) over the
 * storage worker's `remotes`, with secrets sealed by `safeStorage`. Owner
 * calls run here, through `net.fetch` (plan Appendix A, P4.4), so the
 * owner secret never reaches a renderer and no renderer chooses the
 * server.
 *
 * Electron-free: `fetch`, storage, the sealer and the clock are injected.
 */
import {
  createShareClient,
  type ShareClient,
  type ShareLibrary,
} from "@/lib/sharing/share-client";
import type { ShareKeys } from "@/lib/sharing/share-keys";

import type { SafeFields } from "./diagnostics";
import type { StorageCall } from "./doc-handlers";
import type { Sealer } from "./secret-sealer";
import { makeShareKeys } from "./share-crypto";

export {
  COMMIT_POLL_MS,
  COMMIT_POLLS,
  SHARE_REQUEST_TIMEOUT_MS,
  type ShareConnection,
} from "@/lib/sharing/share-client";

export type ShareServiceDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  call: StorageCall;
  sealer: Sealer;
  /** The sync server's origin, `wss://…` (the build's, never a renderer's). */
  server: string;
  /** The web host links point at (`tiny.docs.plus`). */
  linkHost: string;
  /** The client schema `POST /api/shares` declares (`CLIENT_SCHEMA`). */
  schema: number;
  makeKeys?: () => ShareKeys | Promise<ShareKeys>;
  sleep?: (ms: number) => Promise<void>;
  commitPolls?: number;
  log?: (event: string, fields?: SafeFields) => void;
};

/** The storage worker's `remotes` and documents, as the share client uses them. */
export function workerShareLibrary(call: StorageCall): ShareLibrary {
  return {
    getRemote: (docId) => call("getRemote", { docId }),
    remoteSecrets: (docId) => call("remoteSecrets", { docId }),
    putRemote: async (input) => {
      await call("putRemote", input);
    },
    setRemoteStatus: async (input) => {
      await call("setRemoteStatus", input);
    },
    deleteRemote: async (input) => {
      await call("deleteRemote", input);
    },
    listRemotes: () => call("listRemotes", {}),
    findRemote: (input) => call("findRemote", input),
    lineage: async (docId) => (await call("docIdentity", { docId })).lineage,
    createDoc: async () => (await call("createDoc", {})).id,
    discardDoc: async (id) => {
      await call("trashDoc", { id }).catch(() => 0);
      await call("purgeDoc", { id }).catch(() => 0);
    },
  };
}

export function createShareService(deps: ShareServiceDeps): ShareClient {
  return createShareClient({
    fetch: deps.fetch,
    library: workerShareLibrary(deps.call),
    sealer: deps.sealer,
    server: deps.server,
    linkHost: deps.linkHost,
    schema: deps.schema,
    // Node's CSPRNG in main (`randomBytes`), as before the client moved.
    makeKeys: deps.makeKeys ?? (() => makeShareKeys()),
    sleep: deps.sleep,
    commitPolls: deps.commitPolls,
    log: deps.log,
  });
}

export type ShareServiceMain = ShareClient;
