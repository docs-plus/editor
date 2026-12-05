import type * as Y from "yjs";

import {
  acquireCollabSession,
  type CollabSession,
  releaseCollabSession,
  subscribeSession,
} from "@/lib/collab-session";
import { cloneDocumentInto } from "@/lib/comments/copies";
import { MAX_TABS_PER_CLIENT } from "@/lib/constants";
import type { TabList } from "@/lib/tab-restore";

/**
 * Copy to a new document (#431): the way out of a document refused for its
 * size. A lazy chunk, like `tab-restore`: `useSyncedTabs` loads it when
 * the person asks for a copy.
 *
 * A document grows with its history as well as its content: every deleted
 * paragraph stays behind as a tombstone (an item with its origins), which
 * Yjs needs to merge edits made concurrently or offline. Paste-and-clear
 * cycles can take a document past `MAX_DOC_SIZE_BYTES` with almost nothing
 * left in it. The copy is the content alone, cloned into a new document
 * with no history, so it starts at the size of what it shows.
 */

/** How long the copy may take to reach the server before it gives up. */
export const COPY_TIMEOUT_MS = 20_000;

/** How a copy ended: `copied` opened it, the others left the source open. */
export type CopyOutcome = "copied" | "tab_limit" | "failed";

/** Origin of the copy's one transaction: a local edit, sent like any other. */
export const TAB_COPY_ORIGIN: unique symbol = Symbol("tinydocy-tab-copy");

/** The collab-session calls the copy makes (tests pass their own). */
export type CopySessions = {
  acquire(name: string): CollabSession;
  release(name: string): void;
  subscribe(session: CollabSession, listener: () => void): () => void;
};

const COLLAB_SESSIONS: CopySessions = {
  acquire: acquireCollabSession,
  release: releaseCollabSession,
  subscribe: subscribeSession,
};

/**
 * Resolves once `check` returns a value other than undefined, re-checked
 * on every change of `session`; undefined after `timeoutMs`.
 */
function waitFor<T>(
  sessions: CopySessions,
  session: CollabSession,
  check: () => T | undefined,
  timeoutMs: number,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: T | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      session.provider.off("synced", onChange);
      session.provider.off("unsyncedChanges", onChange);
      resolve(value);
    };
    const onChange = () => {
      const value = check();
      if (value !== undefined) finish(value);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    const unsubscribe = sessions.subscribe(session, onChange);
    session.provider.on("synced", onChange);
    session.provider.on("unsyncedChanges", onChange);
    onChange();
  });
}

/**
 * Copies `source`'s content into a new tab and opens it once the server
 * has the copy. The tab is listed first (its id names the document), then
 * the content is written as one edit after the new document's first sync,
 * so the editor never seeds it: it opens on content.
 *
 * - `tab_limit`: the list is full; nothing changed.
 * - `failed`: the tab could not be listed, or the copy was refused or not
 *   acknowledged within `timeoutMs`. A listed tab stays, holding what
 *   reached it, and the source stays open.
 */
export async function copyToNewTab(
  list: TabList,
  source: { title: string; doc: Y.Doc },
  {
    sessions = COLLAB_SESSIONS,
    timeoutMs = COPY_TIMEOUT_MS,
  }: { sessions?: CopySessions; timeoutMs?: number } = {},
): Promise<CopyOutcome> {
  const index = list.index();
  if (!index) return "failed";
  if (index.snapshot().items.length >= MAX_TABS_PER_CLIENT) return "tab_limit";
  // The source's title: tab titles follow the document's heading, which
  // the copy keeps.
  const tab = index.create({ title: source.title });
  if (!tab) return "failed";

  const session = sessions.acquire(tab.id);
  try {
    const refused = () => session.rejectedReason !== null;
    const synced = await waitFor(
      sessions,
      session,
      () => (refused() ? false : session.hasSynced || undefined),
      timeoutMs,
    );
    if (!synced) return "failed";
    // Still empty: the editor seeds only an empty document, and only after
    // this sync, so nothing has been written to it yet.
    cloneDocumentInto(source.doc, session.doc, TAB_COPY_ORIGIN);
    const acknowledged = await waitFor(
      sessions,
      session,
      () =>
        refused() ? false : !session.provider.hasUnsyncedChanges || undefined,
      timeoutMs,
    );
    if (!acknowledged) return "failed";
    list.activate(tab.id);
    return "copied";
  } finally {
    // The editor opening the tab takes the session over within the
    // release delay, so it is not reloaded.
    sessions.release(tab.id);
  }
}
