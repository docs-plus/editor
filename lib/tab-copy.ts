import { WebSocketStatus } from "@hocuspocus/provider";
import type { Editor, TiptapEditorHTMLElement } from "@tiptap/core";
import type * as Y from "yjs";

import { announceLater } from "@/lib/announce-later";
import {
  acquireCollabSession,
  type CollabSession,
  forgetLocalCopy,
  releaseCollabSession,
  subscribeSession,
} from "@/lib/collab-session";
import { cloneDocumentInto } from "@/lib/comments/copies";
import { MAX_TABS_PER_CLIENT } from "@/lib/constants";
import { getSharedHocuspocusSocket } from "@/lib/hocuspocus";
import { t } from "@/lib/i18n/t-core";
import { generateId } from "@/lib/tab-api";
import type { TabList } from "@/lib/tab-restore";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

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
 *
 * The copy is written under a new id and listed only once the server
 * holds it: the tab list is shared by every sandbox visitor, and anyone
 * opening a listed, still-empty document would seed a title into it.
 */

/**
 * The copy's one deadline, from the click: the new document must have
 * synced by then, or the copy fails and nothing is listed. Once its content
 * is written, the deadline only turns "Copying…" into "Still saving the
 * copy…": a connected upload is waited for, however long it takes.
 */
export const COPY_DEADLINE_MS = 20_000;

/** How long the copy's editor may take to open before focus is left alone. */
const FOCUS_WAIT_MS = 10_000;

/**
 * How a copy ended. `copied` listed it (and opened it, if the source was
 * still open); the others left the source open and listed nothing.
 * - `tab_limit`: the list is full.
 * - `offline`: the socket isn't connected, or the connection was lost.
 *   A copy already written keeps uploading when it is back, and the next
 *   try picks it up.
 * - `failed`: the new document never synced, the server refused it, or
 *   the tab list is gone.
 */
export type CopyOutcome = "copied" | "tab_limit" | "offline" | "failed";

/** While copying: `saving` once past the deadline with the upload going on. */
export type CopyProgress = "copying" | "saving";

/** What the copy reads from the source document; no title lists Untitled. */
export type CopySource = { id: string; title?: string; doc: Y.Doc };

/** Origin of the copy's one transaction: a local edit, sent like any other. */
export const TAB_COPY_ORIGIN: unique symbol = Symbol("tinydocy-tab-copy");

/** The collab-session calls the copy makes (tests pass their own). */
export type CopySessions = {
  acquire(name: string): CollabSession;
  release(name: string): void;
  subscribe(session: CollabSession, listener: () => void): () => void;
  /** Drops the device copy of a document that will never be listed. */
  forget(name: string): void;
};

/** The shared socket's state (tests pass their own). */
export type CopyConnection = {
  online(): boolean;
  subscribe(listener: () => void): () => void;
};

export type CopyOptions = {
  onProgress?: (progress: CopyProgress) => void;
  sessions?: CopySessions;
  connection?: CopyConnection;
  deadlineMs?: number;
};

const COLLAB_SESSIONS: CopySessions = {
  acquire: acquireCollabSession,
  release: releaseCollabSession,
  subscribe: subscribeSession,
  forget: forgetLocalCopy,
};

const SHARED_SOCKET: CopyConnection = {
  online: () =>
    getSharedHocuspocusSocket().status === WebSocketStatus.Connected,
  subscribe: (listener) => {
    const socket = getSharedHocuspocusSocket();
    socket.on("status", listener);
    return () => socket.off("status", listener);
  },
};

/** A source's copy: one at a time, resumed by a retry. */
type Copy = {
  /** The new document's id; listed once the server holds its content. */
  readonly id: string;
  run: Promise<CopyOutcome> | null;
  progress: CopyProgress;
  readonly watchers: Set<(progress: CopyProgress) => void>;
};

/** By source document id. */
const copies = new Map<string, Copy>();

function setProgress(copy: Copy, progress: CopyProgress): void {
  if (copy.progress === progress) return;
  copy.progress = progress;
  for (const watcher of copy.watchers) watcher(progress);
}

/** Calls `onProgress` with `copy`'s progress until its run settles. */
function follow(
  copy: Copy,
  run: Promise<CopyOutcome>,
  onProgress: CopyOptions["onProgress"],
): Promise<CopyOutcome> {
  if (!onProgress) return run;
  copy.watchers.add(onProgress);
  onProgress(copy.progress);
  return run.finally(() => copy.watchers.delete(onProgress));
}

type Wait<T> = {
  check: () => T | undefined;
  timeoutMs: number;
  /** Called at the timeout instead of giving up: the wait goes on. */
  onTimeout?: () => void;
};

/**
 * Resolves once `check` returns a value other than undefined, re-checked
 * on every change of the session or the socket; undefined at the timeout,
 * unless `onTimeout` is given.
 */
function waitFor<T>(
  sessions: CopySessions,
  connection: CopyConnection,
  session: CollabSession,
  { check, timeoutMs, onTimeout }: Wait<T>,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: T | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      unwatch();
      session.provider.off("synced", onChange);
      session.provider.off("unsyncedChanges", onChange);
      session.provider.off("authenticationFailed", onChange);
      resolve(value);
    };
    const onChange = () => {
      const value = check();
      if (value !== undefined) finish(value);
    };
    const timer = setTimeout(
      () => (onTimeout ? onTimeout() : finish(undefined)),
      Math.max(0, timeoutMs),
    );
    const unsubscribe = sessions.subscribe(session, onChange);
    const unwatch = connection.subscribe(onChange);
    session.provider.on("synced", onChange);
    session.provider.on("unsyncedChanges", onChange);
    session.provider.on("authenticationFailed", onChange);
    onChange();
  });
}

const isEmpty = (doc: Y.Doc): boolean =>
  doc.getXmlFragment(EDITOR_FRAGMENT_NAME).length === 0;

const titleOf = (source: CopySource): string =>
  source.title || t("tabs.untitled", "Untitled");

/** The open document's editor, if one is mounted. */
function openEditor(): Editor | null {
  const dom = document.querySelector<TiptapEditorHTMLElement>(
    ".document-editor-content .ProseMirror",
  );
  const editor = dom?.editor;
  return editor && !editor.isDestroyed ? editor : null;
}

/**
 * Focuses the copy's editor once it replaces `previous`, if focus has
 * nowhere else to be: the notice's button went with the source's editor,
 * which leaves focus on `<body>`. Gives up after {@link FOCUS_WAIT_MS}.
 */
function focusWhenOpen(previous: Editor | null): void {
  const started = performance.now();
  const look = () => {
    const editor = openEditor();
    if (editor && editor !== previous && editor.isEditable) {
      const active = document.activeElement;
      if (!active || active === document.body) editor.commands.focus("start");
      return;
    }
    if (performance.now() - started < FOCUS_WAIT_MS)
      requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/**
 * Lists the copy right after its source, then opens it if the source is
 * still the open tab, or else says it is ready.
 */
function listCopy(list: TabList, source: CopySource, id: string): CopyOutcome {
  const index = list.index();
  if (!index) return "failed";
  const { items } = index.snapshot();
  if (items.length >= MAX_TABS_PER_CLIENT) return "tab_limit";
  if (!index.create({ id, title: source.title })) return "failed";
  const at = items.findIndex((item) => item.id === source.id);
  if (at >= 0) index.move(id, at + 1);

  const title = titleOf(source);
  if (list.active() !== source.id) {
    announceLater(
      t("core.notice.copyReady", "The copy of “{title}” is in a new tab.", {
        title,
      }),
    );
    return "copied";
  }
  const previous = openEditor();
  list.activate(id);
  focusWhenOpen(previous);
  announceLater(
    t(
      "core.notice.copyOpened",
      "Opened a copy of “{title}”. Comments stay with the original.",
      { title },
    ),
  );
  return "copied";
}

type Attempt = { outcome: CopyOutcome; keep: boolean };

/**
 * One try at `copy`: waits for the new document's first sync, writes the
 * content if the document is still empty (a retry finds it written), waits
 * until the server holds it, then lists it. `keep`: the content may be on
 * the server or on its way, so the next try resumes this copy.
 */
async function attempt(
  list: TabList,
  source: CopySource,
  copy: Copy,
  sessions: CopySessions,
  connection: CopyConnection,
  deadlineMs: number,
): Promise<Attempt> {
  const deadline = Date.now() + deadlineMs;
  const session = sessions.acquire(copy.id);
  const refused = () => session.rejectedReason !== null;
  // A refused rejoin (a rate or connection limit) that rejects nothing:
  // the server won't answer this session until it reconnects, so the
  // copy ends as offline and the next try resumes it.
  let turnedAway = false;
  const onTurnedAway = () => {
    turnedAway = true;
  };
  session.provider.on("authenticationFailed", onTurnedAway);
  const settledBy =
    <T>(ready: () => T | undefined) =>
    () =>
      refused()
        ? "failed"
        : turnedAway || !connection.online()
          ? "offline"
          : ready();
  // Nothing of it reached the server: forget the device's copy too.
  const discard = (outcome: CopyOutcome): Attempt => {
    sessions.forget(copy.id);
    return { outcome, keep: false };
  };
  try {
    const synced = await waitFor(sessions, connection, session, {
      check: settledBy(() => (session.hasSynced ? "synced" : undefined)),
      timeoutMs: deadline - Date.now(),
    });
    if (synced !== "synced") return discard(synced ?? "failed");
    // Only an empty document is written: an earlier try's content is kept,
    // never doubled.
    if (isEmpty(session.doc)) {
      cloneDocumentInto(source.doc, session.doc, TAB_COPY_ORIGIN);
    }
    const saved = await waitFor(sessions, connection, session, {
      check: settledBy(() =>
        session.provider.hasUnsyncedChanges ? undefined : "saved",
      ),
      timeoutMs: deadline - Date.now(),
      onTimeout: () => setProgress(copy, "saving"),
    });
    if (saved === "failed") return discard("failed");
    if (saved === "offline") return { outcome: "offline", keep: true };
    return { outcome: listCopy(list, source, copy.id), keep: true };
  } finally {
    session.provider.off("authenticationFailed", onTurnedAway);
    // Unacknowledged content keeps the session alive until the server has
    // it. Once listed and opened, the editor takes the session over within
    // the release delay, so it is not reloaded.
    sessions.release(copy.id);
  }
}

/**
 * Copies `source`'s content into a new document and lists it as a tab
 * once the server holds it (see {@link CopyOutcome}). One copy per source
 * runs at a time: a second call while one runs follows it, and a call
 * after an `offline` or `tab_limit` end resumes the same document.
 * `onProgress` hears "copying", then "saving" past the deadline.
 */
export function copyToNewTab(
  list: TabList,
  source: CopySource,
  {
    onProgress,
    sessions = COLLAB_SESSIONS,
    connection = SHARED_SOCKET,
    deadlineMs = COPY_DEADLINE_MS,
  }: CopyOptions = {},
): Promise<CopyOutcome> {
  const existing = copies.get(source.id);
  if (existing?.run) return follow(existing, existing.run, onProgress);

  const index = list.index();
  if (!index) return Promise.resolve("failed");
  if (index.snapshot().items.length >= MAX_TABS_PER_CLIENT)
    return Promise.resolve("tab_limit");
  if (!connection.online()) return Promise.resolve("offline");

  const copy: Copy = existing ?? {
    id: generateId(),
    run: null,
    progress: "copying",
    watchers: new Set(),
  };
  copy.progress = "copying";
  copies.set(source.id, copy);
  const run = attempt(list, source, copy, sessions, connection, deadlineMs)
    .catch((): Attempt => ({ outcome: "failed", keep: false }))
    .then(({ outcome, keep }) => {
      copy.run = null;
      if (outcome === "copied" || !keep) copies.delete(source.id);
      return outcome;
    });
  copy.run = run;
  return follow(copy, run, onProgress);
}

/** Forgets every copy in progress (tests). */
export function resetCopiesForTests(): void {
  copies.clear();
}
