/**
 * The server's memory budget (`HOCUS_MAX_LOADED_DOC_BYTES`): past it, Hocus
 * refuses to load another document and refuses edits that add content,
 * both as `server_busy`. The editor stops syncing that document: read-only,
 * a notice that says the server is busy, and Reload to try again. It never
 * rejoins on its own; in production a reconnect loop gets the address
 * banned by Throttle.
 *
 * Its own Hocus with a small budget, filled by a script client.
 */
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
} from "@hocuspocus/provider";
import { expect, type Page, test } from "@playwright/test";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";

import { withClientVersion } from "@/lib/schema-version";
import {
  openOperatorDb,
  type SpawnedHocus,
  spawnHocus,
} from "@/tests/helpers/spawn-hocus";

import { EditorPage } from "./helpers/editor-page";

/** Every loaded document together; the filler takes most of it. */
const BUDGET = 60_000;
/** Long enough for a reconnect loop (one rejoin a second or faster) to show. */
const WATCH_MS = 12_000;
/** Lines the filler writes: about 44 KB, most of the budget. */
const FILLER_LINES = 450;
/** Hocuspocus `MessageType.Auth`: one per (re)join of a document. */
const AUTH = 2;
const NOTICE = ".document-size-notice";

// CSP `connect-src` pins the default collab host; this spec talks to its own.
test.use({ bypassCSP: true });
test.setTimeout(120_000);
test.describe.configure({ mode: "serial" });

let hocus: SpawnedHocus;

test.beforeAll(async () => {
  hocus = await spawnHocus({ HOCUS_MAX_LOADED_DOC_BYTES: String(BUDGET) });
});

test.afterAll(async () => {
  await hocus.stop();
});

const nonce = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function until(check: () => boolean, what: string, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * A script client that writes `paragraphs` lines to `name` and keeps it
 * loaded until `close()`. Returns the document's encoded size.
 */
async function holdOpen(name: string, paragraphs: number) {
  const document = new Y.Doc();
  const websocketProvider = new HocuspocusProviderWebsocket({
    url: withClientVersion(hocus.url),
    maxAttempts: 1,
  });
  const provider = new HocuspocusProvider({
    websocketProvider,
    name,
    document,
  });
  provider.attach();
  await until(() => provider.isSynced, `${name} synced`);
  document.transact(() => {
    document.getXmlFragment("default").insert(
      0,
      Array.from({ length: paragraphs }, (_, i) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText(`line ${i} ${"x".repeat(48)}`)]);
        return paragraph;
      }),
    );
  });
  await until(() => !provider.hasUnsyncedChanges, `${name} acknowledged`);
  const bytes = Y.encodeStateAsUpdate(document).byteLength;
  return {
    bytes,
    /** Disconnects, then waits for Hocus to store it and unload it. */
    async close() {
      provider.destroy();
      websocketProvider.destroy();
      await expect
        .poll(() => storedBytes(name))
        .toBeGreaterThanOrEqual(bytes * 0.9);
      // Hocus unloads right after the last disconnect's store.
      await new Promise((resolve) => setTimeout(resolve, 1000));
    },
  };
}

/** Stored bytes of `name` once Hocus has written it. */
function storedBytes(name: string): number {
  const db = openOperatorDb(hocus.dbPath);
  try {
    const row = db
      .query("SELECT length(data) AS bytes FROM documents WHERE name = ?")
      .get(name) as { bytes: number } | null;
    return row?.bytes ?? 0;
  } finally {
    db.close();
  }
}

/** Auth frames the page sends for `name`: one per join or rejoin. */
function countJoins(page: Page, name: string): () => number {
  let joins = 0;
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload === "string") return;
      try {
        const decoder = decoding.createDecoder(new Uint8Array(payload));
        const key = decoding.readVarString(decoder);
        if (key.split("\0")[0] !== name) return;
        if (decoding.readVarUint(decoder) === AUTH) joins++;
      } catch {
        // Not a Hocuspocus frame.
      }
    });
  });
  return () => joins;
}

/** Server log lines that refused `name` as `server_busy`. */
const refusals = (name: string) =>
  hocus
    .stderr()
    .split("\n")
    .filter((line) => line.includes("server_busy") && line.includes(name))
    .length;

async function useSpecHocus(page: Page) {
  await page.addInitScript((url) => {
    (window as Window & { __HOCUS_URL?: string }).__HOCUS_URL = url;
  }, hocus.url);
}

test("a document refused at load says the server is busy, never rejoins, and Reload opens it once there is room", async ({
  page,
}) => {
  const storedId = `busy-stored-${nonce()}`;
  const stored = await holdOpen(storedId, 250);
  await stored.close();
  const filler = await holdOpen(`busy-filler-${nonce()}`, FILLER_LINES);
  // Room for neither the stored document nor the paste below.
  expect(filler.bytes + storedBytes(storedId)).toBeGreaterThan(BUDGET);
  expect(filler.bytes).toBeLessThan(BUDGET - 5_000);

  await useSpecHocus(page);
  const joins = countJoins(page, storedId);
  await new EditorPage(page).goto(storedId, { waitForEditor: false });

  const notice = page.locator(NOTICE);
  await expect(notice.getByRole("alert")).toContainText("server is busy", {
    timeout: 15_000,
  });
  await expect(notice.getByRole("button", { name: "Reload" })).toBeVisible();
  await page.waitForTimeout(WATCH_MS);
  expect(joins()).toBe(1);
  expect(refusals(storedId)).toBe(1);

  // Room again: Reload opens it, editable.
  await filler.close();
  await notice.getByRole("button", { name: "Reload" }).click();
  const editorPage = new EditorPage(page);
  await editorPage.waitForSync();
  await expect(page.locator(".tiptap")).toContainText("line 249");
  await expect(page.locator(NOTICE)).toHaveCount(0);
});

test("an edit refused past the budget stops syncing, read-only, with no reconnect loop", async ({
  page,
}) => {
  const filler = await holdOpen(`busy-filler-${nonce()}`, FILLER_LINES);
  const id = `busy-edit-${nonce()}`;
  await useSpecHocus(page);
  const joins = countJoins(page, id);
  const editorPage = new EditorPage(page);
  await editorPage.goto(id);
  await editorPage.waitForSync();

  // About 25 KB of new content: past what the filler leaves.
  await page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    editor.commands.insertContentAt(
      editor.state.doc.content.size,
      Array.from({ length: 300 }, (_, i) => ({
        type: "paragraph",
        content: [{ type: "text", text: `pasted line ${i} ${"y".repeat(40)}` }],
      })),
    );
  });

  const notice = page.locator(NOTICE);
  await expect(notice.getByRole("alert")).toContainText("server is busy", {
    timeout: 15_000,
  });
  await expect(page.locator(".tiptap")).toHaveAttribute(
    "contenteditable",
    "false",
  );
  await page.waitForTimeout(WATCH_MS);
  expect(joins()).toBe(1);
  expect(refusals(id)).toBe(1);
  await filler.close();
});
