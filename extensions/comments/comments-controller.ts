/**
 * The comments core on a live editor (comments design §5, §8): the lazy
 * chunk's entry. One controller per document session. It keeps each
 * thread's range, re-anchors after local structural edits, re-resolves
 * after remote ones and comment changes, and draws open threads in the
 * decoration host's `comments` layer. Never `registerPlugin` (it would
 * re-create every plugin view): it listens with `editor.on` and
 * `Y.Map.observe`, and every listener, timer and frame goes on destroy.
 *
 * Imports from the editor chunk are types only; what it needs at runtime
 * comes in `deps` (contract A16).
 */
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import type * as Y from "yjs";

// Types only: the `setDecorationLayer` command's declaration.
import type {} from "@/extensions/decoration-host/decoration-host";
import {
  anchorsOnlyLiveHere,
  type CommentRange,
  createAnchorPair,
  resolveAnchors,
  sameRange,
} from "@/lib/comments/anchors";
import { cleanAuthorName } from "@/lib/comments/clean";
import type { CommentsDeps } from "@/lib/comments/deps";
import {
  type Anchors,
  type Author,
  anchorKey,
  type CommentValue,
  type Id,
  parseKey,
  type Status,
  statusKey,
  type ThreadHead,
  threadKey,
} from "@/lib/comments/model";
import {
  createRangeTracker,
  type RangeTracker,
  reanchor,
  refreshAnchors,
} from "@/lib/comments/reanchor";
import { isRenderableEntry } from "@/lib/comments/renderable";
import { commentRangeFor, quoteOf } from "@/lib/comments/selection";
import {
  type CommentResult,
  type CommentStore,
  createCommentStore,
} from "@/lib/comments/store";
import {
  applyTransaction,
  type SuggestionView,
  suggestableText,
  suggestionOf,
  undoManagerOf,
  viewSuggestion,
} from "@/lib/comments/suggestion";
import { readThreads, type Thread } from "@/lib/comments/threads";

/** The decoration host layer comments draw in (document-editor-config). */
export const COMMENTS_LAYER = "comments";
/** A thread shows Detached only after its anchor has failed this long. */
export const DETACHED_AFTER_MS = 1_500;
/** Threads resolved per idle slice when a document opens (§8). */
export const OPEN_SLICE = 50;

export interface CommentsControllerOptions {
  editor: Editor;
  /** The Y.Doc the editor's sync plugin is bound to. */
  doc: Y.Doc;
  deps: CommentsDeps;
  canComment: () => boolean;
  canManageAll?: () => boolean;
  /**
   * This window's name and colour (`getUserIdentity()`), read at each
   * write; the colour is always a palette entry. `id` is this browser's
   * author id in this document (`authorIdFor(lineage)`, SEC-002), resolved
   * before attaching.
   */
  identity: () => CommentIdentity;
  /**
   * Skips the Yjs check after typing at or after a thread's range, where
   * it can't find anything (`insertionKeepsAnchors`). Default true; tests
   * turn it off to show the skip changes nothing.
   */
  skipTypingChecks?: boolean;
  /** Defaults to `requestAnimationFrame`; tests drive `flush()` instead. */
  schedule?: (run: () => void) => () => void;
  /** Defaults to `requestIdleCallback` (or a timeout). */
  idle?: (run: () => void) => () => void;
  now?: () => number;
}

export interface CommentIdentity {
  id: Id;
  name: string;
  color: string;
}

/** The author comments store: the name cleaned and cut to 40 (§4.2). */
export function authorOf({ id, name, color }: CommentIdentity): Author {
  return {
    id,
    n: cleanAuthorName(name) || "Anonymous",
    k: color as Author["k"],
  };
}

export interface CommentsSnapshot {
  threads: readonly Thread[];
  /** Each thread's current range (live: read it when drawing). */
  ranges: ReadonlyMap<Id, CommentRange>;
  /** Threads whose anchor has failed for `DETACHED_AFTER_MS`. */
  detached: ReadonlySet<Id>;
}

export interface CommentsController {
  readonly store: CommentStore;
  /**
   * A new thread on `range` (the draft's), else on the selection (or the
   * word at the caret).
   */
  createFromSelection(
    body: string,
    range?: CommentRange | null,
    /** A suggested replacement for the range's text (§9.2). */
    suggestion?: string,
  ): CommentResult<{ tid: Id }>;
  /**
   * The text a suggestion on `range` would start from, or why Suggest a
   * change is off (it spans blocks, or is longer than a quote).
   */
  suggestable(range: CommentRange): ReturnType<typeof suggestableText>;
  /**
   * Whether `tid`'s suggestion can be applied now, over formatting, and
   * whether the editor takes edits at all (Apply shows only then).
   */
  suggestion(tid: Id): SuggestionView & { editable: boolean };
  /**
   * Apply (§9.2): the range becomes the suggestion in one transaction
   * inside the editor's undo, then the thread is resolved as applied. The
   * returned `undo` is the pill's: an editor undo while the Apply is still
   * the top step, then a reopen.
   */
  applySuggestion(tid: Id): CommentResult<{ undo: () => void }>;
  /**
   * The range a new comment on the selection would take, or `null` ("Select
   * text to comment on."). Reads the document only.
   */
  selectionRange(): CommentRange | null;
  /**
   * The draft card's range (§11.1), drawn with the "draft" tint and mapped
   * through every change until it is cleared; `null` clears it.
   */
  setDraft(range: CommentRange | null): void;
  /** The draft's range now, mapped; `null` once its text is gone. */
  draftRange(): CommentRange | null;
  /** The active thread (§11.4): its highlight gets the stronger tint. */
  setActive(tid: Id | null): void;
  /**
   * The innermost open, attached thread whose range holds `pos` (§5.4), or
   * the next one after `after` among them (⌥-click cycles).
   */
  threadAt(pos: number, after?: Id | null): Id | null;
  /**
   * Draws highlights only for these threads (the active one and the draft
   * always), or for every thread with `null` (the default). ProseMirror's
   * `DecorationSet.forChild` scans the decorated top-level blocks once for
   * every top-level block on each view update, so 300 highlights cost
   * about 10% of a keystroke in a large document; the UI keeps the set to
   * the threads near the viewport and moves it on scroll.
   */
  setWindow(tids: ReadonlySet<Id> | null): void;
  /** Hide Comments (§11.2): draws no highlight while hidden. */
  setHidden(hidden: boolean): void;
  /** This browser's author id in this document ("own" messages, §6.1). */
  authorId(): Id;
  /** Re-attach to selection (§11.8): new anchors, the old pair kept. */
  reattach(tid: Id): CommentResult;
  getSnapshot(): CommentsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Runs the pending frame now (tests, and before reading positions). */
  flush(): void;
  destroy(): void;
}

const sameIds = (
  a: ReadonlySet<Id> | null,
  b: ReadonlySet<Id> | null,
): boolean => {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
};

function frame(run: () => void): () => void {
  const id = requestAnimationFrame(run);
  return () => cancelAnimationFrame(id);
}

/** An idle slice runs within this long even on a busy main thread. */
export const IDLE_TIMEOUT_MS = 500;

function idleSlice(run: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 16);
  return () => clearTimeout(id);
}

export function attachComments({
  editor,
  doc,
  deps,
  canComment,
  canManageAll,
  identity,
  skipTypingChecks = true,
  schedule = frame,
  idle = idleSlice,
  now = Date.now,
}: CommentsControllerOptions): CommentsController {
  const store = createCommentStore({
    doc,
    canComment,
    canManageAll,
    author: () => authorOf(identity()),
    now,
  });
  const tracker: RangeTracker = createRangeTracker(deps);
  /** Threads to resolve from Yjs in the next frame. */
  const toResolve = new Set<Id>();
  /** When each failing anchor started failing. */
  const failingSince = new Map<Id, number>();
  const detached = new Set<Id>();
  const listeners = new Set<() => void>();
  let snapshot: CommentsSnapshot | null = null;
  let cancelFrame: (() => void) | null = null;
  let cancelIdle: (() => void) | null = null;
  let detachTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;
  /** The comments map changed since the last frame. */
  let commentsChanged = false;
  /** A re-anchor is queued as a microtask (see `onTransaction`). */
  let reanchorQueued = false;
  /** Threads still to resolve on open, parked until the binding exists. */
  let awaitingBinding: Id[] | null = null;
  let draft: CommentRange | null = null;
  /**
   * The draft's range as Yjs positions: a collaborator's change reaches
   * ProseMirror as one replace over whole top-level blocks, whose mapping
   * would collapse a draft inside them, so it is resolved from these.
   */
  let draftAnchors: Pick<Anchors, "s" | "e"> | null = null;
  /** The draft moved in a remote change: the next frame redraws. */
  let draftMoved = false;
  let active: Id | null = null;
  let hidden = false;
  /** The active card shows a suggestion: its Apply follows the text. */
  let suggestionTouched = false;
  /** The threads drawn (`setWindow`); `null` draws every thread. */
  let drawn: ReadonlySet<Id> | null = null;

  const binding = () => deps.syncBinding(editor.state);

  /** Each thread's end anchor item, decoded once per anchor bytes. */
  const endItems = new Map<
    Id,
    { bytes: Uint8Array; id: { client: number; clock: number } | null }
  >();

  /**
   * The thread's end anchor sits on a live character, never redone: only
   * then does typing after the range leave its anchors alone (see
   * `insertionKeepsAnchors`). A deleted end (by this client or a
   * collaborator) or a type-based one keeps the Yjs check.
   */
  function endIsLive(tid: Id): boolean {
    const anchors = store.map.get(anchorKey(tid)) as Anchors | undefined;
    if (!anchors) return false;
    let end = endItems.get(tid);
    if (end?.bytes !== anchors.e) {
      let id: { client: number; clock: number } | null = null;
      try {
        id = deps.Y.decodeRelativePosition(anchors.e).item ?? null;
      } catch {
        id = null;
      }
      end = { bytes: anchors.e, id };
      endItems.set(tid, end);
    }
    if (!end.id) return false;
    try {
      const item = deps.Y.getItem(doc.store, end.id) as unknown as {
        deleted: boolean;
        redone: unknown;
      };
      return !item.deleted && item.redone === null;
    } catch {
      return false;
    }
  }

  function queueReanchor() {
    if (reanchorQueued) return;
    reanchorQueued = true;
    queueMicrotask(runReanchor);
  }

  function notify() {
    snapshot = null;
    for (const listener of listeners) listener();
  }

  function isOpen(tid: Id): boolean {
    return !(store.map.get(statusKey(tid)) as Status | undefined)?.r;
  }

  /**
   * Adopts a selection the browser has moved but ProseMirror hasn't read
   * yet: a click lands at mouseup, and its `selectionchange` can come tens
   * of milliseconds later on a busy page. Redrawing the highlights writes
   * the editor's selection back to the DOM, which would drop that click
   * and leave the caret where it was (comments typing gate, batch E: the
   * caret stayed at the end of a long document). ProseMirror's own
   * observer reads it; `domObserver` isn't typed, so it is reached here.
   */
  function adoptPendingSelection() {
    (
      editor.view as unknown as { domObserver?: { flush?: () => void } }
    ).domObserver?.flush?.();
  }

  /** Redraws the layer; an editor without the host draws nothing. */
  function draw() {
    // Destroyed: a late call (the layer's deferred teardown) draws nothing.
    if (destroyed || editor.isDestroyed) return;
    adoptPendingSelection();
    if (destroyed || editor.isDestroyed) return;
    const { doc: pmDoc } = editor.state;
    const size = pmDoc.content.size;
    const decorations = [];
    if (!hidden) {
      for (const [tid, { from, to }] of tracker.ranges) {
        if (detached.has(tid) || !isOpen(tid) || to > size) continue;
        if (drawn && !drawn.has(tid) && tid !== active) continue;
        decorations.push(
          deps.inlineDecoration(from, to, {
            class:
              tid === active
                ? "comment-range comment-range--active"
                : "comment-range",
            "data-comment-thread": tid,
          }),
        );
      }
    }
    // The draft shows even while hidden: the writer just asked for it.
    if (draft && draft.to <= size) {
      decorations.push(
        deps.inlineDecoration(draft.from, draft.to, {
          class: "comment-range comment-range--draft",
        }),
      );
    }
    editor.commands.setDecorationLayer?.(
      COMMENTS_LAYER,
      deps.createDecorationSet(pmDoc, decorations),
    );
  }

  function armDetachTimer() {
    if (detachTimer || !failingSince.size) return;
    detachTimer = setTimeout(() => {
      detachTimer = null;
      if (destroyed) return;
      let changed = false;
      const at = now();
      for (const [tid, since] of failingSince) {
        if (at - since >= DETACHED_AFTER_MS && !detached.has(tid)) {
          detached.add(tid);
          changed = true;
        }
      }
      armDetachTimer();
      if (changed) notify();
    }, DETACHED_AFTER_MS);
  }

  /** Resolves `tids` from Yjs; returns whether any range changed. */
  function resolve(tids: Iterable<Id>): boolean {
    const current = binding();
    if (!current) return false;
    let changed = false;
    /** Threads only this client can resolve, after its undo or redo. */
    const onlyHere: Id[] = [];
    for (const tid of tids) {
      const anchors = store.map.get(anchorKey(tid)) as Anchors | undefined;
      const range = anchors ? resolveAnchors(deps, current, anchors) : null;
      if (!store.map.has(threadKey(tid))) {
        changed = tracker.ranges.delete(tid) || changed;
        failingSince.delete(tid);
        detached.delete(tid);
        continue;
      }
      if (range) {
        if (!sameRange(tracker.ranges.get(tid), range)) changed = true;
        tracker.ranges.set(tid, range);
        failingSince.delete(tid);
        if (detached.delete(tid)) changed = true;
        if (anchors && anchorsOnlyLiveHere(deps, current.doc, anchors)) {
          onlyHere.push(tid);
        }
      } else {
        changed = tracker.ranges.delete(tid) || changed;
        if (!failingSince.has(tid)) failingSince.set(tid, now());
      }
    }
    if (onlyHere.length && canComment()) {
      refreshAnchors(deps, current, store, onlyHere);
    }
    armDetachTimer();
    return changed;
  }

  /**
   * The re-anchor after local structural edits (§5.3). It runs in a
   * microtask, never a frame: the ranges it reads must still be the local
   * transaction's mapping, and a collaborator's update (its own task, a
   * WebSocket message) would map them through a whole-span replace first.
   * A frame also never comes in a hidden tab. A thread it skips has its
   * text deleted here; its anchor stays for undo, so nothing is retried.
   */
  function runReanchor() {
    reanchorQueued = false;
    if (destroyed || editor.isDestroyed) return;
    const pending = tracker.takePending();
    if (!pending.size) return;
    const current = binding();
    const verified = new Set<Id>();
    if (current && canComment()) {
      reanchor(
        deps,
        current,
        editor.state.doc,
        store,
        tracker,
        pending,
        verified,
      );
    }
    for (const tid of pending) if (!verified.has(tid)) toResolve.add(tid);
    if (toResolve.size) requestFrame();
  }

  /** Keeps the draft's Yjs pair in step with its range (after local edits). */
  function anchorDraft() {
    const current = binding();
    draftAnchors =
      draft && current ? createAnchorPair(deps, current, draft) : null;
  }

  function moveDraft(transaction: Transaction) {
    if (!draft) return;
    const remote = deps.isChangeOrigin(transaction);
    const current = remote ? binding() : null;
    const resolved =
      current && draftAnchors
        ? resolveAnchors(deps, current, draftAnchors)
        : null;
    if (resolved) {
      draft = resolved;
    } else {
      // Start sticks to the text after it, end to the text before it.
      const from = transaction.mapping.map(draft.from, 1);
      const to = transaction.mapping.map(draft.to, -1);
      draft = from < to ? { from, to } : null;
    }
    if (remote) draftMoved = true;
    // Local: the sync plugin has written Yjs by now.
    else anchorDraft();
  }

  function runFrame() {
    cancelFrame = null;
    if (destroyed || editor.isDestroyed) return;
    const tids = [...toResolve];
    toResolve.clear();
    // Mapping alone moved the ranges; the layer mapped its set the same way.
    const moved = resolve(tids);
    if (moved || commentsChanged || draftMoved) draw();
    draftMoved = false;
    // Typing that only maps ranges notifies nobody (no per-keystroke work),
    // unless the active card shows a suggestion whose Apply it may change.
    if (moved || commentsChanged || suggestionTouched) notify();
    commentsChanged = false;
    suggestionTouched = false;
  }

  function requestFrame() {
    if (!cancelFrame && !destroyed) cancelFrame = schedule(runFrame);
  }

  const onTransaction = ({ transaction }: { transaction: Transaction }) => {
    if (awaitingBinding && binding()) {
      const rest = awaitingBinding;
      awaitingBinding = null;
      resolveOnOpen(rest);
    }
    if (!transaction.docChanged) return;
    if (active && (store.map.get(threadKey(active)) as ThreadHead)?.sg) {
      suggestionTouched = true;
    }
    if (draft) moveDraft(transaction);
    if (deps.isChangeOrigin(transaction)) {
      // Never re-anchor from a remote change: its mapping is one replace
      // over the changed span and would invent positions (§5.3).
      for (const tid of tracker.remote(transaction)) toResolve.add(tid);
      // Undo can bring back the text of a thread that has no range, without
      // touching the comments map. Usually there is none.
      for (const tid of failingSince.keys()) toResolve.add(tid);
    } else {
      tracker.local(transaction, skipTypingChecks ? endIsLive : undefined);
      // The sync plugin has written Yjs by now (Tiptap emits `transaction`
      // after the view update). The re-anchor asks for a frame only when it
      // leaves threads to resolve, so typing schedules none.
      if (tracker.ranges.size) queueReanchor();
      return;
    }
    requestFrame();
  };

  const onComments = (event: Y.YMapEvent<CommentValue>) => {
    commentsChanged = true;
    for (const key of event.keysChanged) {
      const parsed = parseKey(key);
      if (parsed) toResolve.add(parsed.tid);
    }
    requestFrame();
  };

  /** First resolution, in idle slices of `OPEN_SLICE` threads (§8). */
  function resolveOnOpen(rest: Id[]) {
    cancelIdle = null;
    if (destroyed || !rest.length) return;
    if (!binding()) {
      // The sync plugin sets its binding with a transaction: wait for it.
      awaitingBinding = rest;
      return;
    }
    if (resolve(rest.slice(0, OPEN_SLICE))) draw();
    notify();
    const next = rest.slice(OPEN_SLICE);
    if (next.length) cancelIdle = idle(() => resolveOnOpen(next));
  }

  editor.on("transaction", onTransaction);
  store.map.observe(onComments);
  const heads: Id[] = [];
  for (const key of store.map.keys()) {
    if (key.startsWith("t:")) heads.push(key.slice(2));
  }
  resolveOnOpen(heads);

  return {
    store,

    createFromSelection(body, at, suggestion) {
      const current = binding();
      const { doc: pmDoc, selection } = editor.state;
      const range = at
        ? commentRangeFor(pmDoc, at.from, at.to)
        : commentRangeFor(pmDoc, selection.from, selection.to);
      // i18n-ignore: a result code, not text
      if (!range) return { ok: false, reason: "empty" };
      const anchors = current && createAnchorPair(deps, current, range);
      // i18n-ignore: a result code, not text
      if (!anchors) return { ok: false, reason: "empty" };
      if (suggestion !== undefined && !suggestableText(pmDoc, range).ok) {
        // i18n-ignore: a result code, not text
        return { ok: false, reason: "empty" };
      }
      const result = store.create({
        anchors,
        quote: quoteOf(pmDoc, range),
        body,
        ...(suggestion === undefined ? {} : { suggestion }),
      });
      if (result.ok) {
        tracker.ranges.set(result.tid, range);
        if (drawn) drawn = new Set([...drawn, result.tid]);
        draft = null;
        draftAnchors = null;
        draw();
      }
      return result;
    },

    suggestable: (range) => suggestableText(editor.state.doc, range),

    suggestion(tid) {
      const head = store.map.get(threadKey(tid)) as ThreadHead | undefined;
      if (!head || detached.has(tid)) {
        return { fresh: false, formatted: false, editable: false };
      }
      return {
        ...viewSuggestion(editor.state.doc, tracker.ranges.get(tid), head),
        editable: editor.isEditable,
      };
    },

    applySuggestion(tid) {
      const head = store.map.get(threadKey(tid)) as ThreadHead | undefined;
      const range = tracker.ranges.get(tid);
      // Read from the shared map: only a suggestion that passes the same
      // rule as the server's entry check is ever written into the text.
      const sg = suggestionOf(head);
      if (!sg || !range || detached.has(tid)) {
        // i18n-ignore: a result code, not text
        return { ok: false, reason: "missing" };
      }
      if (!canComment() || !editor.isEditable) {
        // i18n-ignore: a result code, not text
        return { ok: false, reason: "not-allowed" };
      }
      // Resolved already (applied here or elsewhere, or by hand).
      // i18n-ignore: a result code, not text
      if (!isOpen(tid)) return { ok: false, reason: "resolved" };
      if (!viewSuggestion(editor.state.doc, range, head as ThreadHead).fresh) {
        // i18n-ignore: a result code, not text
        return { ok: false, reason: "stale" };
      }
      const blocked = store.writable(tid);
      if (blocked) return { ok: false, reason: blocked };
      const before = editor.state.doc;
      const manager = undoManagerOf(editor.state);
      manager?.stopCapturing();
      editor.view.dispatch(applyTransaction(editor.state, tid, range, sg));
      manager?.stopCapturing();
      // `WriteGate` drops a local change it refuses: nothing was applied.
      if (editor.state.doc === before) {
        // i18n-ignore: a result code, not text
        return { ok: false, reason: "not-allowed" };
      }
      const step = manager?.undoStack.at(-1);
      store.markApplied(tid);
      return {
        ok: true,
        undo: () => {
          if (editor.isDestroyed) return;
          // Only while the Apply is still the top step (§9.2).
          if (
            manager &&
            step !== undefined &&
            manager.undoStack.at(-1) === step
          ) {
            editor.commands.undo?.();
          }
          store.setResolved(tid, false);
        },
      };
    },

    selectionRange() {
      const { doc: pmDoc, selection } = editor.state;
      return commentRangeFor(pmDoc, selection.from, selection.to);
    },

    setDraft(range) {
      if (sameRange(draft, range)) return;
      draft = range;
      anchorDraft();
      draw();
    },

    draftRange: () => draft,

    setActive(tid) {
      if (tid === active) return;
      active = tid;
      draw();
    },

    threadAt(pos, after = null) {
      const found: { tid: Id; size: number }[] = [];
      for (const [tid, { from, to }] of tracker.ranges) {
        if (pos < from || pos > to || detached.has(tid) || !isOpen(tid)) {
          continue;
        }
        found.push({ tid, size: to - from });
      }
      if (!found.length) return null;
      // Innermost first; ties in id order, so cycling is stable.
      found.sort((a, b) => a.size - b.size || (a.tid < b.tid ? -1 : 1));
      const at = after ? found.findIndex(({ tid }) => tid === after) : -1;
      return found[(at + 1) % found.length].tid;
    },

    authorId: () => identity().id,

    setWindow(tids) {
      if (sameIds(drawn, tids)) return;
      drawn = tids;
      draw();
    },

    setHidden(next) {
      if (next === hidden) return;
      hidden = next;
      draw();
    },

    reattach(tid) {
      const current = binding();
      const { doc: pmDoc, selection } = editor.state;
      const range =
        selection.from < selection.to
          ? commentRangeFor(pmDoc, selection.from, selection.to)
          : null;
      const anchors =
        range && current && createAnchorPair(deps, current, range);
      // i18n-ignore: a result code, not text
      if (!range || !anchors) return { ok: false, reason: "empty" };
      const result = store.setAnchors(tid, anchors, "reattach");
      if (result.ok) {
        tracker.ranges.set(tid, range);
        if (drawn) drawn = new Set([...drawn, tid]);
        failingSince.delete(tid);
        detached.delete(tid);
        draw();
      }
      return result;
    },

    getSnapshot() {
      snapshot ??= {
        threads: readThreads(store.map, isRenderableEntry),
        ranges: tracker.ranges,
        detached: new Set(detached),
      };
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    flush() {
      if (reanchorQueued) runReanchor();
      if (!cancelFrame) return;
      cancelFrame();
      runFrame();
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      editor.off("transaction", onTransaction);
      store.map.unobserve(onComments);
      cancelFrame?.();
      cancelIdle?.();
      if (detachTimer) clearTimeout(detachTimer);
      listeners.clear();
      endItems.clear();
      if (!editor.isDestroyed) {
        editor.commands.setDecorationLayer?.(
          COMMENTS_LAYER,
          deps.createDecorationSet(editor.state.doc, []),
        );
      }
    },
  };
}
