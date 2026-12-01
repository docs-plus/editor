"use client";

import type { Editor } from "@tiptap/core";
import {
  type ComponentType,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import type { UserIdentityDialogProps } from "@/components/tiptap-ui/user-identity-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CommentsController } from "@/extensions/comments/comments-controller";
import type { CommentRange } from "@/lib/comments/anchors";
import { CLIENT_LIMITS } from "@/lib/comments/limits";
import type { Id } from "@/lib/comments/model";
import type { CommentRole } from "@/lib/comments/permissions";
import type { SeenStorage } from "@/lib/comments/seen";
import { isOpen, type Thread } from "@/lib/comments/threads";
import type { UiIntent } from "@/lib/editor-actions/ui-intents";
import { MessageSquareIcon } from "@/lib/icons";
import type { NameResult, UserIdentity } from "@/lib/user-identity";

import { CommentCount } from "./comment-count";
import { CommentField } from "./comment-field";
import { CommentsPanel, type PanelSort, type PanelTab } from "./comments-panel";
import { blockedCopy, COMMENT_COPY } from "./copy";
import {
  lineTop,
  measurePage,
  type PageGeometry,
  visibleRange,
} from "./geometry";
import { readHidden, writeHidden } from "./hidden";
import { markerLines, placeCards, stepFrom, surfaceFor } from "./layout";
import { useNewThreads } from "./new-threads";
import { type CardContext, ThreadCard } from "./thread-card";

import "./comments.css";

/** A comment intent the editor shell forwarded, numbered so each runs once. */
export interface CommentsRequest {
  intent: UiIntent;
  seq: number;
}

/** The identity field "Change" opens (§11.1), from the editor side. */
export interface CommentsIdentity {
  current(): UserIdentity;
  save(identity: UserIdentity): NameResult;
  colors: readonly string[];
  /** The identity dialog's chunk (`loadIdentityDialog`). */
  load(): Promise<ComponentType<UserIdentityDialogProps>>;
}

export interface CommentsLayerProps {
  editor: Editor;
  controller: CommentsController;
  request: CommentsRequest | null;
  /** `canComment()` (§6.2), read at each render and write. */
  canComment: () => boolean;
  /** The sharer, or the owner of a Local or library document. */
  manageAll: boolean;
  /** A live document (shares): delete and offline copy differ. */
  shared: boolean;
  role: CommentRole;
  readOnlyReason: string | null;
  /** The server has comments read-only (`HOCUS_COMMENTS=readonly`). */
  serverReadOnly?: boolean;
  identity: CommentsIdentity;
  /** macOS: ⌥⌘M is bound, so the copy names it. */
  mac: boolean;
  /** Where the New dot's record lives (§11.9): desktop only. */
  seen?: SeenStorage;
}

/** Threads placed beyond the viewport on each side (§8: one screen). */
const NEAR_THREADS = 12;
/**
 * Highlights drawn beyond the viewport on each side: a scroll redraws the
 * window in its next frame, so a couple are enough.
 */
const HIGHLIGHT_MARGIN = 2;
const PILL_MS = 8_000;
const NOTICE_MS = 4_000;

interface Pill {
  text: string;
  undo?: () => void;
}

/** Ids of open, attached threads in document order. */
function inDocumentOrder(
  threads: readonly Thread[],
  ranges: ReadonlyMap<Id, CommentRange>,
  detached: ReadonlySet<Id>,
): Id[] {
  return threads
    .filter(
      (thread) =>
        isOpen(thread) && ranges.has(thread.tid) && !detached.has(thread.tid),
    )
    .map((thread) => thread.tid)
    .sort(
      (a, b) =>
        (ranges.get(a)?.from ?? 0) - (ranges.get(b)?.from ?? 0) ||
        (a < b ? -1 : 1),
    );
}

const sameLines = (a: Map<string, number>, b: Map<string, number>) => {
  if (a.size !== b.size) return false;
  for (const [id, top] of a) if (b.get(id) !== top) return false;
  return true;
};

const DRAFT_ID = "draft";

/** Open threads with no line (Detached): counted, shown only in the panel. */
const countDetachedOpen = (
  threads: readonly Thread[],
  detached: ReadonlySet<Id>,
) =>
  threads.filter((thread) => isOpen(thread) && detached.has(thread.tid)).length;

/**
 * The comments UI on one editor (comments design §11, P4.10): the draft
 * card, highlights' tints and activation, the rail, markers and the panel.
 * One lazy chunk, loaded once the comments controller attaches. It imports
 * no editor-chunk module at runtime (contract A16): the editor, the
 * controller and the identity helpers come in as props. Its listeners
 * (view clicks, selection, scroll, resize) go when it unmounts.
 */
export function CommentsLayer({
  editor,
  controller,
  request,
  canComment,
  manageAll,
  shared,
  role,
  readOnlyReason,
  serverReadOnly = false,
  identity,
  mac,
  seen,
}: CommentsLayerProps) {
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const view = editor.view;
  const wrapper = view.dom.closest<HTMLElement>(".document-editor-wrapper");
  const page = view.dom.closest<HTMLElement>(".document-editor-content");

  const [active, setActiveState] = useState<Id | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [tab, setTab] = useState<PanelTab>("open");
  const [sort, setSort] = useState<PanelSort>("document");
  // Hide Comments, per window (preferences design: `tinydocy-window`).
  const [hidden, setHiddenState] = useState(readHidden);
  const [panelFocus, setPanelFocus] = useState<{ id: Id | null; n: number }>({
    id: null,
    n: 0,
  });
  const [pill, setPill] = useState<Pill | null>(null);
  const [hasSelection, setHasSelection] = useState(
    () => !editor.state.selection.empty,
  );
  const [offline, setOffline] = useState(false);
  const [geometry, setGeometry] = useState<PageGeometry | null>(null);
  const [lines, setLines] = useState<Map<string, number>>(() => new Map());
  const [identityOpen, setIdentityOpen] = useState(false);
  const replyDrafts = useRef(new Map<Id, string>());
  const [lostReply, setLostReply] = useState<string | null>(null);

  const surface = geometry
    ? surfaceFor(geometry.rightSpace, geometry.viewportWidth)
    : "highlights";
  // Hidden comments have no rail: the draft opens in the panel instead.
  const railShown = surface === "rail" && !hidden;
  const canWrite = canComment();
  const blocked = canWrite
    ? null
    : blockedCopy(role, readOnlyReason, serverReadOnly);

  const order = useMemo(
    () => inDocumentOrder(snapshot.threads, snapshot.ranges, snapshot.detached),
    [snapshot],
  );
  const threadsById = useMemo(
    () => new Map(snapshot.threads.map((thread) => [thread.tid, thread])),
    [snapshot],
  );

  const setHidden = useCallback((next: boolean) => {
    setHiddenState(next);
    writeHidden(next);
  }, []);

  // Hidden: no highlights (the controller's layer), no rail, no markers.
  // The pane's attribute tells the palette which of Hide and Show to offer.
  useLayoutEffect(() => {
    controller.setHidden(hidden);
    wrapper?.toggleAttribute("data-comments-hidden", hidden);
    return () => wrapper?.removeAttribute("data-comments-hidden");
  }, [controller, hidden, wrapper]);

  const news = useNewThreads(controller, snapshot.threads, seen);
  const openedNew = news?.opened;
  const setActive = useCallback(
    (tid: Id | null) => {
      setActiveState(tid);
      controller.setActive(tid);
      if (tid) openedNew?.(tid);
    },
    [controller, openedNew],
  );

  // A thread deleted (or resolved) while active stops being active; a
  // reply typed into a deleted thread is kept with Copy Reply (§11.10).
  useEffect(() => {
    if (active && !threadsById.has(active)) {
      const lost = replyDrafts.current.get(active);
      if (lost?.trim()) setLostReply(lost);
      replyDrafts.current.delete(active);
      setActive(null);
    }
  }, [active, threadsById, setActive]);

  const showPill = useCallback((text: string, undo?: () => void) => {
    setPill({ text, undo });
  }, []);

  useEffect(() => {
    if (!pill) return;
    const id = window.setTimeout(
      () => setPill(null),
      pill.undo ? PILL_MS : NOTICE_MS,
    );
    return () => window.clearTimeout(id);
  }, [pill]);

  // Offline in a live document: posts wait for the connection (§11.10).
  useEffect(() => {
    if (!shared) return;
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, [shared]);

  const closeDraft = useCallback(() => {
    controller.setDraft(null);
    setDraftOpen(false);
  }, [controller]);

  const openPanel = useCallback((focus: Id | null) => {
    setPanelOpen(true);
    setTab("open");
    setPanelFocus((last) => ({ id: focus, n: last.n + 1 }));
  }, []);

  const startDraft = useCallback(() => {
    if (!canComment()) {
      showPill(
        blockedCopy(role, readOnlyReason, serverReadOnly) ??
          COMMENT_COPY.viewLink,
      );
      return;
    }
    const range = controller.selectionRange();
    if (!range) {
      showPill(COMMENT_COPY.noText);
      return;
    }
    setActive(null);
    controller.setDraft(range);
    setDraftOpen(true);
  }, [
    canComment,
    controller,
    role,
    readOnlyReason,
    serverReadOnly,
    setActive,
    showPill,
  ]);

  /** Enter on a card (§11.5): caret at the range's start, line at the top. */
  const goTo = useCallback(
    (tid: Id) => {
      const range = controller.getSnapshot().ranges.get(tid);
      if (!range) return;
      setActive(tid);
      editor.commands.setTextSelection(range.from);
      view.focus();
      requestAnimationFrame(() => {
        const { node } = view.domAtPos(range.from);
        const element =
          node instanceof Element ? node : (node.parentElement ?? view.dom);
        element.scrollIntoView({ block: "start" });
      });
    },
    [controller, editor, view, setActive],
  );

  // Forwarded intents, each once. A layout effect: the draft's field takes
  // focus in the same task as the command, so no keystroke reaches the
  // selection in between.
  const handledSeq = useRef(0);
  useLayoutEffect(() => {
    if (!request || request.seq === handledSeq.current) return;
    handledSeq.current = request.seq;
    switch (request.intent.type) {
      case "comment.add":
        startDraft();
        break;
      case "comments.panel":
        openPanel(active ?? order[0] ?? null);
        break;
      case "comments.hide":
        setHidden(!hidden);
        break;
      case "comments.step": {
        const tid = stepFrom(
          order,
          controller.getSnapshot().ranges,
          editor.state.selection.from,
          request.intent.dir,
          active,
        );
        if (tid) goTo(tid);
        else if (snapshot.threads.length) showPill(COMMENT_COPY.noOpen);
        else showPill(mac ? COMMENT_COPY.emptyOpenMac : COMMENT_COPY.emptyOpen);
        break;
      }
    }
  }, [
    request,
    startDraft,
    openPanel,
    active,
    order,
    hidden,
    setHidden,
    controller,
    editor,
    goTo,
    showPill,
    mac,
    snapshot,
  ]);

  // The draft opens at the top of the panel when there is no rail.
  useEffect(() => {
    if (draftOpen && geometry && !railShown) openPanel(null);
  }, [draftOpen, geometry, railShown, openPanel]);

  const activeRef = useRef(active);
  activeRef.current = active;
  const surfaceRef = useRef(surface);
  surfaceRef.current = surface;

  // Clicks on highlights activate the innermost thread; ⌥-click cycles
  // (§5.4). On phones a tap opens it in the sheet.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("[data-comment-thread]")) return;
      const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (!at) return;
      const tid = controller.threadAt(
        at.pos,
        event.altKey ? activeRef.current : null,
      );
      if (!tid) return;
      setActive(tid);
      if (surfaceRef.current === "highlights") openPanel(tid);
    };
    view.dom.addEventListener("click", onClick);
    return () => view.dom.removeEventListener("click", onClick);
  }, [view, controller, setActive, openPanel]);

  // The caret entering a range activates its thread without moving focus
  // (§11.4); leaving every range clears it.
  useEffect(() => {
    const onSelection = () => {
      const { selection } = editor.state;
      setHasSelection(!selection.empty);
      if (!selection.empty) return;
      const tid = controller.threadAt(selection.from);
      if (tid !== activeRef.current) setActive(tid);
    };
    editor.on("selectionUpdate", onSelection);
    return () => {
      editor.off("selectionUpdate", onSelection);
    };
  }, [editor, controller, setActive]);

  // Line tops for the threads near the viewport, and the page geometry:
  // one batch of reads per frame, on scroll, resize and range changes.
  const frame = useRef(0);
  const draftOpenRef = useRef(draftOpen);
  draftOpenRef.current = draftOpen;
  const lastDraftTop = useRef<number | null>(null);
  if (!draftOpen) lastDraftTop.current = null;
  const measure = useCallback(() => {
    frame.current = 0;
    if (!wrapper || !page || editor.isDestroyed) return;
    const next = measurePage(wrapper, page);
    setGeometry((last) =>
      last &&
      last.rightSpace === next.rightSpace &&
      last.railLeft === next.railLeft &&
      last.viewportWidth === next.viewportWidth &&
      last.panelTop === next.panelTop
        ? last
        : next,
    );
    const { ranges } = controller.getSnapshot();
    const pane = wrapper.getBoundingClientRect();
    const scrollTop = wrapper.scrollTop;
    const near = new Map<string, number>();
    const window = visibleRange(view, wrapper);
    if (window) {
      const first = order.findIndex(
        (tid) => (ranges.get(tid)?.to ?? 0) >= window.from,
      );
      let last = order.findIndex(
        (tid) => (ranges.get(tid)?.from ?? 0) > window.to,
      );
      // Past every thread: none is near, so none is drawn.
      if (first < 0) controller.setWindow(new Set());
      if (first >= 0) {
        if (last < 0) last = order.length;
        const lo = Math.max(0, first - NEAR_THREADS);
        const hi = Math.min(order.length, last + NEAR_THREADS);
        // Highlights only near the viewport (`setWindow`): every highlight
        // costs each keystroke a scan in ProseMirror's view update.
        controller.setWindow(
          new Set(
            order.slice(
              Math.max(0, first - HIGHLIGHT_MARGIN),
              Math.min(order.length, last + HIGHLIGHT_MARGIN),
            ),
          ),
        );
        for (let at = lo; at < hi; at++) {
          const tid = order[at];
          const range = ranges.get(tid);
          const top = range && lineTop(view, range.from, pane.top, scrollTop);
          if (top !== null && top !== undefined) near.set(tid, Math.round(top));
        }
      }
    }
    // An open draft keeps its card (and the text typed in it) even when
    // its text is gone: it stays at the last line it had.
    const draft = controller.draftRange();
    const draftTop = draft && lineTop(view, draft.from, pane.top, scrollTop);
    if (draftTop !== null && draftTop !== undefined) {
      lastDraftTop.current = Math.round(draftTop);
    }
    if (draftOpenRef.current && lastDraftTop.current !== null) {
      near.set(DRAFT_ID, lastDraftTop.current);
    }
    setLines((last) => (sameLines(last, near) ? last : near));
  }, [wrapper, page, editor, controller, view, order]);

  const schedule = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(measure);
  }, [measure]);

  // The first pass runs before paint: the surface decides where a draft
  // opens, and no card flashes in the wrong place.
  const measured = useRef(false);
  useLayoutEffect(() => {
    if (measured.current) return;
    measured.current = true;
    measure();
  }, [measure]);

  // Ranges, the draft and the active card all move lines or cards.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each is a trigger, read through `measure`
  useEffect(() => {
    schedule();
  }, [schedule, snapshot, draftOpen, active]);

  useEffect(() => {
    if (!wrapper) return;
    const resize = new ResizeObserver(schedule);
    resize.observe(wrapper);
    resize.observe(view.dom);
    wrapper.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      resize.disconnect();
      wrapper.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [wrapper, view, schedule]);

  // The layer clears its tints when it goes. `data-comments` tells tests
  // (and styles) the layer is on.
  useEffect(() => {
    wrapper?.setAttribute("data-comments", "on");
    return () => wrapper?.removeAttribute("data-comments");
  }, [wrapper]);
  // Only when the layer really goes. A cleanup that is followed at once by
  // the same setup (React's development double mount, which runs right
  // after the first Comment mounts the layer and has opened the draft)
  // must not drop the draft it opened.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queueMicrotask(() => {
        if (mountedRef.current) return;
        // The core alone draws every thread again.
        controller.setWindow(null);
        controller.setActive(null);
        controller.setDraft(null);
      });
    };
  }, [controller]);

  const ctx: CardContext = {
    controller,
    myId: controller.authorId(),
    canWrite,
    manageAll,
    shared,
    offline,
    hasSelection,
    activate: (tid) => setActive(tid),
    goTo,
    focusEditor: () => view.focus(),
    pill: showPill,
    replyChanged: (tid, body) => {
      replyDrafts.current.set(tid, body);
    },
    fresh: news?.fresh,
    watchNew: news?.watch,
  };

  const identityDone = useCallback(
    (saved: UserIdentity | null) => {
      setIdentityOpen(false);
      if (saved) editor.commands.updateUser?.(saved);
    },
    [editor],
  );

  const firstUse = !snapshot.threads.some((thread) =>
    thread.messages.some((message) => message.au.id === ctx.myId),
  );

  const draftCard = draftOpen ? (
    <DraftCard
      key="draft"
      firstUse={firstUse}
      name={identity.current().name}
      onChangeIdentity={() => setIdentityOpen(true)}
      offline={offline}
      suggestable={(() => {
        const range = controller.draftRange();
        return range
          ? controller.suggestable(range)
          : ({ ok: false, reason: "spans" } as const);
      })()}
      onSubmit={(body, suggestion) => {
        const range = controller.draftRange();
        if (!range) return { ok: false, reason: "empty" } as const;
        const result = controller.createFromSelection(body, range, suggestion);
        if (result.ok) {
          setDraftOpen(false);
          // Focus returns to the editor, collapsed at the range's end.
          editor.commands.setTextSelection(range.to);
          view.focus();
        }
        return result;
      }}
      onCancel={() => {
        closeDraft();
        view.focus();
      }}
    />
  ) : null;

  if (!wrapper) return null;

  return (
    <>
      <CommentCount
        wrapper={wrapper}
        count={
          order.length + countDetachedOpen(snapshot.threads, snapshot.detached)
        }
        panelOpen={panelOpen}
        onOpen={() =>
          panelOpen
            ? setPanelOpen(false)
            : openPanel(active ?? order[0] ?? null)
        }
        onComment={hasSelection && canWrite ? startDraft : null}
      />
      {railShown && geometry && (
        <CommentsRail
          left={geometry.railLeft}
          order={order}
          lines={lines}
          threads={threadsById}
          detached={snapshot.detached}
          active={draftOpen ? DRAFT_ID : active}
          draft={draftCard}
          ctx={ctx}
          container={wrapper}
        />
      )}
      {surface === "markers" &&
        geometry &&
        !hidden &&
        createPortal(
          <CommentMarkers
            left={geometry.railLeft - 12}
            order={order}
            lines={lines}
            onOpen={(tid) => {
              setActive(tid);
              openPanel(tid);
            }}
          />,
          wrapper,
        )}
      {panelOpen && (
        <CommentsPanel
          threads={snapshot.threads}
          order={order}
          detached={snapshot.detached}
          active={active}
          focus={panelFocus}
          draft={railShown ? null : draftCard}
          ctx={ctx}
          blocked={blocked}
          top={geometry?.panelTop ?? 0}
          emptyCopy={mac ? COMMENT_COPY.emptyOpenMac : COMMENT_COPY.emptyOpen}
          tab={tab}
          onTab={setTab}
          sort={sort}
          onSort={setSort}
          hidden={hidden}
          onToggleHidden={() => setHidden(!hidden)}
          onClose={() => {
            setPanelOpen(false);
            if (draftOpen && !railShown) closeDraft();
            view.focus();
          }}
        />
      )}
      {lostReply && (
        <div className="cm-pill" role="status" data-comment-lost>
          <span>{COMMENT_COPY.threadGone}</span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              void navigator.clipboard?.writeText(lostReply);
              setLostReply(null);
            }}
          >
            {COMMENT_COPY.copyReply}
          </Button>
        </div>
      )}
      {pill && !lostReply && (
        <div className="cm-pill" role="status" data-comment-pill>
          <span>{pill.text}</span>
          {pill.undo && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                pill.undo?.();
                setPill(null);
              }}
            >
              {COMMENT_COPY.undo}
            </Button>
          )}
        </div>
      )}
      {identityOpen && (
        <IdentityDialog identity={identity} onDone={identityDone} />
      )}
    </>
  );
}

/**
 * "Commenting as Calm Otter · Change", then the field (§11.1), and Suggest
 * a change (§9.2): a one-line field pre-filled with the quoted text.
 */
function DraftCard({
  firstUse,
  name,
  onChangeIdentity,
  offline,
  suggestable,
  onSubmit,
  onCancel,
}: {
  firstUse: boolean;
  name: string;
  onChangeIdentity: () => void;
  offline: boolean;
  /** The text a suggestion would start from, or why it can't be made. */
  suggestable:
    | { ok: true; text: string }
    | { ok: false; reason: "spans" | "long" };
  onSubmit: (
    body: string,
    suggestion: string | undefined,
  ) => ReturnType<Parameters<typeof CommentField>[0]["onSubmit"]>;
  onCancel: () => void;
}) {
  const [suggesting, setSuggesting] = useState(false);
  const [suggestion, setSuggestion] = useState(
    suggestable.ok ? suggestable.text : "",
  );
  const blocked = suggestable.ok
    ? undefined
    : suggestable.reason === "spans"
      ? COMMENT_COPY.suggestSpans
      : COMMENT_COPY.suggestLong;
  return (
    <article className="cm-card" data-comment-draft data-active>
      <CommentField
        label={COMMENT_COPY.draftPlaceholder}
        placeholder={COMMENT_COPY.draftPlaceholder}
        submitLabel={COMMENT_COPY.post}
        autoFocus
        onSubmit={(body) =>
          onSubmit(body, suggesting && !blocked ? suggestion : undefined)
        }
        onCancel={onCancel}
        header={
          <>
            {firstUse ? (
              <p className="cm-muted" data-comment-as>
                {COMMENT_COPY.commentingAs} <strong dir="auto">{name}</strong>
                {" · "}
                <button
                  type="button"
                  className="cm-link"
                  onClick={onChangeIdentity}
                >
                  {COMMENT_COPY.change}
                </button>
              </p>
            ) : null}
            <div className="cm-suggest">
              <Button
                size="xs"
                variant="outline"
                aria-pressed={suggesting && !blocked}
                disabled={!!blocked}
                title={blocked}
                aria-description={blocked}
                data-comment-suggest
                onClick={() => setSuggesting((on) => !on)}
              >
                {COMMENT_COPY.suggestToggle}
              </Button>
              {suggesting && !blocked ? (
                <Input
                  className="cm-suggest-field"
                  aria-label={COMMENT_COPY.suggestionField}
                  dir="auto"
                  maxLength={CLIENT_LIMITS.suggestion}
                  value={suggestion}
                  onChange={(event) => setSuggestion(event.target.value)}
                  onKeyDown={(event) => {
                    // One line: Enter never posts from here by accident.
                    if (event.key === "Enter") event.preventDefault();
                  }}
                />
              ) : null}
            </div>
          </>
        }
        footer={
          offline ? <p className="cm-muted">{COMMENT_COPY.offline}</p> : null
        }
      />
    </article>
  );
}

/**
 * The rail (§11.2, §11.3): cards beside their lines in the right margin,
 * only those near the viewport (§8). Placement reads card heights after
 * render and writes `top` straight to the nodes: no React state per pass.
 */
function CommentsRail({
  left,
  order,
  lines,
  threads,
  detached,
  active,
  draft,
  ctx,
  container,
}: {
  left: number;
  order: readonly Id[];
  lines: ReadonlyMap<string, number>;
  threads: ReadonlyMap<Id, Thread>;
  detached: ReadonlySet<Id>;
  active: string | null;
  draft: React.ReactNode;
  ctx: CardContext;
  container: HTMLElement;
}) {
  const nodes = useRef(new Map<string, HTMLElement>());
  const ids = useMemo(() => {
    const placed = order.filter((tid) => lines.has(tid));
    if (draft && lines.has(DRAFT_ID)) {
      // The draft sits in document order by its line.
      const top = lines.get(DRAFT_ID) ?? 0;
      const at = placed.findIndex((tid) => (lines.get(tid) ?? 0) > top);
      placed.splice(at < 0 ? placed.length : at, 0, DRAFT_ID);
    }
    return placed;
  }, [order, lines, draft]);

  const place = useRef(() => {});
  place.current = () => {
    const boxes = ids.map((id) => ({
      id,
      wanted: lines.get(id) ?? 0,
      height: nodes.current.get(id)?.offsetHeight ?? 0,
    }));
    const tops = placeCards(boxes, active);
    for (const [id, top] of tops) {
      const node = nodes.current.get(id);
      if (node) node.style.top = `${top}px`;
    }
  };

  useLayoutEffect(() => place.current());

  // A card that grows on its own (a reply typed, an edit) moves the rest.
  const resize = useMemo(
    () =>
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => place.current()),
    [],
  );
  useEffect(() => () => resize?.disconnect(), [resize]);

  // One stable ref callback per card, so React never detaches and
  // re-attaches them on each render.
  const refs = useRef(new Map<string, (node: HTMLElement | null) => void>());
  const refFor = (id: string) => {
    let ref = refs.current.get(id);
    if (!ref) {
      ref = (node: HTMLElement | null) => {
        const last = nodes.current.get(id);
        if (last && last !== node) resize?.unobserve(last);
        if (node) {
          nodes.current.set(id, node);
          resize?.observe(node);
        } else {
          nodes.current.delete(id);
          refs.current.delete(id);
        }
      };
      refs.current.set(id, ref);
    }
    return ref;
  };

  return createPortal(
    <section
      className="cm-rail"
      aria-label={COMMENT_COPY.railLabel}
      style={{ left }}
      data-comments-rail
    >
      {ids.map((id) =>
        id === DRAFT_ID ? (
          <div key={id} ref={refFor(id)} className="cm-rail-slot">
            {draft}
          </div>
        ) : (
          (() => {
            const thread = threads.get(id);
            return thread ? (
              <div key={id} ref={refFor(id)} className="cm-rail-slot">
                <ThreadCard
                  thread={thread}
                  detached={detached.has(id)}
                  active={active === id}
                  variant="rail"
                  ctx={ctx}
                />
              </div>
            ) : null;
          })()
        ),
      )}
    </section>,
    container,
  );
}

/** One 20 px marker per commented line in a narrow margin (§11.2). */
function CommentMarkers({
  left,
  order,
  lines,
  onOpen,
}: {
  left: number;
  order: readonly Id[];
  lines: ReadonlyMap<string, number>;
  onOpen: (tid: Id) => void;
}) {
  const rows = markerLines(
    order
      .filter((tid) => lines.has(tid))
      .map((tid) => ({ id: tid, top: lines.get(tid) ?? 0 }))
      .sort((a, b) => a.top - b.top),
  );
  return (
    <div className="cm-markers" data-comment-markers>
      {rows.map((row) => (
        <button
          key={row.ids[0]}
          type="button"
          className="cm-marker"
          style={{ top: row.top, left }}
          aria-label={COMMENT_COPY.markerLabel}
          data-comment-marker={row.ids[0]}
          onClick={() => onOpen(row.ids[0])}
        >
          <MessageSquareIcon aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

/** The existing identity dialog, from its own chunk. */
function IdentityDialog({
  identity,
  onDone,
}: {
  identity: CommentsIdentity;
  onDone: (saved: UserIdentity | null) => void;
}) {
  const [Dialog, setDialog] =
    useState<ComponentType<UserIdentityDialogProps> | null>(null);
  useEffect(() => {
    let live = true;
    identity.load().then(
      (loaded) => live && setDialog(() => loaded),
      () => live && onDone(null),
    );
    return () => {
      live = false;
    };
  }, [identity, onDone]);
  const [current] = useState(identity.current);
  if (!Dialog) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onDone(null);
      }}
      currentUser={current}
      colors={identity.colors}
      onSave={(next) => {
        const result = identity.save(next);
        if (result.ok) onDone(identity.current());
        return result;
      }}
    />
  );
}
