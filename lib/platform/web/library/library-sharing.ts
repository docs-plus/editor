/**
 * Sharing from My documents (W10; web library §8): the pieces the library
 * page composes once its storage is open, in one lazy chunk the page loads
 * only while `NEXT_PUBLIC_LIBRARY_SHARING=1`.
 *
 * - `IdbSecretStore` keeps each share's secrets in the library's `remotes`
 *   store (§8.2: as they are; any key would sit on the same origin).
 * - The shared share client (`share-client.ts`) talks to the build's Hocus
 *   server: a production build ignores the e2e hook (`window.__HOCUS_URL`),
 *   and the library's CSP allows only that server. Links point at the
 *   sandbox (`/s/<id>`).
 * - The in-page share host answers the `share.*` calls the desktop flow
 *   makes (`web-share-host.ts`).
 * - Live images: a joiner's missing image is fetched from the share,
 *   verified and stored in the library (`library-live-assets.ts`).
 */
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { getHocuspocusWsUrl } from "@/lib/hocuspocus";
import { sandboxOrigin } from "@/lib/library/copy-protocol";
import type { BlobStore } from "@/lib/platform/blob-store";
import type { DocStore } from "@/lib/platform/doc-store";
import { CLIENT_SCHEMA } from "@/lib/schema-version";
import { createShareClient, PLAIN_SEALER } from "@/lib/sharing/share-client";
import type { LocksLike } from "@/lib/web-locks";

import type { IdbDocumentIndex } from "./idb-document-index";
import { IdbSecretStore, idbShareLibrary } from "./idb-secret-store";
import type { LibraryDb } from "./library-db";
import { createLibraryLiveAssets } from "./library-live-assets";
import type { WebDocSession } from "./web-doc-session";
import {
  createWebShareHost,
  type ShareBroadcast,
  type StoppedShare,
  type WebShareHost,
} from "./web-share-host";

/** The library's tabs' channel for a share stopped elsewhere. */
export const SHARE_BROADCAST_CHANNEL = "tinydocy-library-share";

/**
 * The sync server shares use: the build's in production, where a script
 * can't redirect them; tests may point a dev build elsewhere.
 */
export function shareServerUrl(): string {
  if (process.env.NODE_ENV === "production")
    return process.env.NEXT_PUBLIC_HOCUS_URL ?? "";
  return getHocuspocusWsUrl();
}

/** A message on the channel, if it is a well-formed stop. */
export function readStopped(data: unknown): StoppedShare | null {
  const message = data as {
    kind?: unknown;
    docId?: unknown;
    shareId?: unknown;
  } | null;
  if (
    message?.kind !== "stopped" ||
    typeof message.docId !== "string" ||
    typeof message.shareId !== "string"
  )
    return null;
  return { docId: message.docId, shareId: message.shareId };
}

/** Null without BroadcastChannel; `close` ends it with the library. */
export function shareBroadcast(): (ShareBroadcast & { close(): void }) | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const channel = new BroadcastChannel(SHARE_BROADCAST_CHANNEL);
  return {
    post({ docId, shareId }) {
      channel.postMessage({ kind: "stopped", docId, shareId });
    },
    listen(onStopped) {
      const onMessage = (event: MessageEvent) => {
        const stopped = readStopped(event.data);
        if (stopped) onStopped(stopped);
      };
      channel.addEventListener("message", onMessage);
      return () => channel.removeEventListener("message", onMessage);
    },
    close: () => channel.close(),
  };
}

export type LibrarySharingDeps = {
  db: LibraryDb;
  index: IdbDocumentIndex;
  session: WebDocSession;
  /** The tab's content store: a fork's state is appended through it. */
  store: Pick<DocStore, "append">;
  /** The tab's image store: fetched images are stored here. */
  blobs: BlobStore;
  locks: LocksLike | null;
};

export type LibrarySharing = {
  host: WebShareHost;
  /** `blobs`, plus fetching a live document's missing images. */
  images: BlobStore;
  live: ReturnType<typeof createLibraryLiveAssets>["live"];
  /** The library closes: stop listening to the other tabs. */
  dispose(): void;
};

/** The sync server's origin (`ws(s)://host[:port]`), or null. */
export function syncServerOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

/** Null when the build has no usable sync server or sandbox origin. */
export function createLibrarySharing(
  deps: LibrarySharingDeps,
): LibrarySharing | null {
  const server = syncServerOrigin(shareServerUrl());
  const links = sandboxOrigin();
  if (!server || !links) return null;
  const { db, index, session } = deps;
  const secrets = new IdbSecretStore(db);
  const library = idbShareLibrary(secrets, db, {
    async createDoc() {
      const entry = index.create();
      if (!entry) throw new Error("The library can't add a document now");
      await index.settled();
      return entry.id;
    },
    async discardDoc(id) {
      await index.trash([id]);
      index.purgeTrash(new Set([id]), false);
      await index.settled();
    },
  });
  const client = createShareClient({
    fetch: (url, init) => fetch(url, init),
    library,
    sealer: PLAIN_SEALER,
    server,
    linkHost: new URL(links).host,
    linkOrigin: links,
    schema: CLIENT_SCHEMA,
  });
  const broadcast = shareBroadcast();
  const host = createWebShareHost({
    db,
    secrets,
    client,
    session,
    blobs: deps.blobs,
    locks: deps.locks,
    broadcast,
    async restoreDoc(id, title) {
      await index.restore([{ id, title }]);
      await index.settled();
    },
    async forkCopy(docId, state) {
      const title =
        index.snapshot().items.find((item) => item.id === docId)?.title ?? "";
      const entry = index.create({ title });
      if (!entry) throw new Error("The library can't add a document now");
      await index.settled();
      await deps.store.append(entry.id, {
        origin: "local",
        update: state,
        title,
        // The open document was migrated when this tab opened it.
        schemaTo: DOC_SCHEMA,
      });
      return entry.id;
    },
  });
  const { live, store } = createLibraryLiveAssets(host, deps.blobs);
  return {
    host,
    images: store,
    live,
    dispose() {
      host.dispose();
      broadcast?.close();
    },
  };
}
