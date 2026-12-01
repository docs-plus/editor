/**
 * Review probe (loop.test.ts), measured against a real Hocus: the one
 * honest edit the comments validator still refuses is changing an
 * attribute of an element the server hasn't received (here a heading
 * lost in flight). The `/s/` session retries and its sync step 2 carries
 * the lost heading, so it recovers: one refusal per such edit, and one
 * more for an edit made while it waits, never a loop.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";

import * as Y from "yjs";

import {
  createShareSession,
  type ShareSession,
} from "@/lib/platform/web/share-doc-session";
import { shareDocumentName } from "@/lib/sharing/share-name";
import { makeShareSecrets } from "@/tests/helpers/share-secrets";
import {
  createTempDbPath,
  type SpawnedHocus,
  spawnHocus,
} from "@/tests/helpers/spawn-hocus";

type ProviderModule = typeof import("@hocuspocus/provider");
type HocuspocusProvider = InstanceType<ProviderModule["HocuspocusProvider"]>;

/** The real provider (see hocus-client-gate.test.ts for why the suffix). */
const { HocuspocusProvider }: ProviderModule = await import(
  `${Bun.resolveSync("@hocuspocus/provider", import.meta.dir)}?unmocked`
);

const TIMEOUT_MS = 40_000;

const servers: SpawnedHocus[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const server of servers.splice(0)) {
    await server.stop();
    rmSync(path.dirname(server.dbPath), { recursive: true, force: true });
  }
});

async function waitFor(condition: () => boolean, what: string, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

async function liveShare() {
  const server = await spawnHocus({
    DB_PATH: createTempDbPath(),
    HOCUS_SHARES: "on",
  });
  servers.push(server);
  const http = server.url.replace("ws://", "http://");
  const secrets = makeShareSecrets();
  const response = await fetch(`${http}/api/shares`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      lineage: crypto.randomUUID(),
      ...secrets.hashes,
      schema: 3,
    }),
  });
  const { share_id: shareId } = (await response.json()) as {
    share_id: string;
  };
  let provider: HocuspocusProvider | undefined;
  const states: string[] = [];
  const session: ShareSession = createShareSession({
    wsUrl: server.url,
    shareId,
    tokens: {
      role: "edit",
      token: secrets.authEdit,
      viewToken: secrets.authView,
    },
    // The shortest backoff: 1 s, then 2 s.
    random: () => 0,
    createProvider: (config) => {
      provider = new HocuspocusProvider({
        url: config.url,
        name: config.name,
        document: config.doc,
        awareness: config.awareness,
        token: config.token,
      });
      return provider;
    },
  });
  cleanups.push(() => session.destroy());
  session.subscribe(() => {
    const connection = session.getConnection();
    const state =
      connection.kind + ("reason" in connection ? `:${connection.reason}` : "");
    if (states.at(-1) !== state) states.push(state);
  });
  await waitFor(() => provider?.isSynced === true, "synced");
  const live = provider as HocuspocusProvider;
  /** What a fresh reader gets from the server now. */
  const stored = async () => {
    const reader = new Y.Doc();
    const readerProvider = new HocuspocusProvider({
      url: `${server.url}/?schema=3&build=test`,
      name: shareDocumentName(shareId),
      document: reader,
      token: secrets.authView,
    });
    try {
      await waitFor(() => readerProvider.isSynced, "reader");
      return reader.getXmlFragment("default").toString();
    } finally {
      readerProvider.destroy();
    }
  };
  return { server, provider: live, doc: live.document, states, stored };
}

const retries = (states: string[]) =>
  states.filter((state) => state.startsWith("retrying")).length;

describe("comments_unresolved for an honest client (§7.3)", () => {
  async function loseHeadingThenEdit(editWhileWaiting: boolean) {
    const { doc, provider, states, stored } = await liveShare();
    const fragment = doc.getXmlFragment("default");
    doc.transact(() => {
      const title = new Y.XmlElement("heading");
      title.setAttribute("level", 1 as unknown as string);
      title.insert(0, [new Y.XmlText("Title")]);
      fragment.insert(0, [title]);
    });
    await waitFor(() => !provider.hasUnsyncedChanges, "title stored");
    // A heading whose update was lost: the provider's own origin is
    // never sent, as if the frame never arrived.
    let lost!: Y.XmlElement;
    doc.transact(() => {
      lost = new Y.XmlElement("heading");
      lost.setAttribute("level", 2 as unknown as string);
      lost.insert(0, [new Y.XmlText("lost")]);
      fragment.insert(1, [lost]);
    }, provider);
    // Changing its level overwrites a value the server lacks: refused.
    lost.setAttribute("level", 3 as unknown as string);
    await waitFor(() => retries(states) > 0, "first refusal");
    if (editWhileWaiting) lost.setAttribute("level", 4 as unknown as string);
    const level = editWhileWaiting ? 4 : 3;
    await waitFor(() => states.at(-1) === "live", "recovered", 20_000);
    let text = "";
    await waitFor(() => !provider.hasUnsyncedChanges, "all sent", 20_000);
    text = await stored();
    return { states, text, level };
  }

  it(
    "one refusal, then the next sync carries the lost heading",
    async () => {
      const { states, text, level } = await loseHeadingThenEdit(false);
      expect(retries(states)).toBe(1);
      expect(states).toEqual(["live", "retrying:comments_unresolved", "live"]);
      expect(text).toContain(`<heading level="${level}">lost</heading>`);
    },
    TIMEOUT_MS,
  );

  it(
    "an edit made while it waits costs one more refusal, never a loop",
    async () => {
      const { states, text, level } = await loseHeadingThenEdit(true);
      expect(retries(states)).toBeLessThanOrEqual(2);
      expect(states.at(-1)).toBe("live");
      expect(text).toContain(`<heading level="${level}">lost</heading>`);
    },
    TIMEOUT_MS,
  );
});
