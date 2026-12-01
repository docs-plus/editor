/**
 * The New dot on cards (comments design §11.9, desktop only): which threads
 * are New (`lib/comments/seen.ts`), clearing one once its card has been on
 * screen for a second or the thread is opened, and storing the record when
 * the document is left (unmount, `pagehide`, hidden). A host with no
 * `SeenStorage` (the web `/s/` view) shows no dot.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { CommentsController } from "@/extensions/comments/comments-controller";
import type { Id } from "@/lib/comments/model";
import { createSeenTracker, type SeenStorage } from "@/lib/comments/seen";
import type { Thread } from "@/lib/comments/threads";

/** On screen this long, a New card is seen (§11.9). */
export const SEEN_AFTER_MS = 1_000;
/** Most of a card in view counts as shown. */
const SHOWN_RATIO = 0.6;
/** A burst of seen cards is stored once. */
const SAVE_AFTER_MS = 1_000;

const NONE: ReadonlySet<Id> = new Set();

export interface NewThreads {
  fresh: ReadonlySet<Id>;
  /** Watches a New card: on screen for a second, it is seen. */
  watch(node: HTMLElement, tid: Id): () => void;
  /** The thread was opened. */
  opened(tid: Id): void;
}

export function useNewThreads(
  controller: CommentsController,
  threads: readonly Thread[],
  seen: SeenStorage | undefined,
): NewThreads | null {
  const tracker = useMemo(
    () =>
      seen
        ? createSeenTracker(
            controller.store.map,
            controller.authorId(),
            seen.read(),
          )
        : null,
    [controller, seen],
  );
  const [version, setVersion] = useState(0);
  const latest = useRef(threads);
  latest.current = threads;

  const fresh = useMemo(
    () => (tracker && version >= 0 ? tracker.fresh(threads) : NONE),
    [tracker, threads, version],
  );
  const freshRef = useRef(fresh);
  freshRef.current = fresh;

  const save = useCallback(() => {
    if (tracker && seen) seen.write(tracker.record(latest.current));
  }, [tracker, seen]);

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markSeen = useCallback(
    (tid: Id) => {
      if (!tracker || !freshRef.current.has(tid)) return;
      const thread = latest.current.find((t) => t.tid === tid);
      if (!thread) return;
      tracker.markSeen(thread);
      setVersion((n) => n + 1);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(save, SAVE_AFTER_MS);
    },
    [tracker, save],
  );

  useEffect(() => {
    if (!tracker) return;
    const onHide = () => {
      if (document.visibilityState === "hidden") save();
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", onHide);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      save();
    };
  }, [tracker, save]);

  const timers = useRef(new Map<Element, ReturnType<typeof setTimeout>>());
  const watched = useRef(new Map<Element, Id>());
  const observer = useMemo(() => {
    if (!tracker || typeof IntersectionObserver === "undefined") return null;
    return new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const tid = watched.current.get(entry.target);
          const timer = timers.current.get(entry.target);
          if (timer) clearTimeout(timer);
          timers.current.delete(entry.target);
          if (!tid || entry.intersectionRatio < SHOWN_RATIO) continue;
          timers.current.set(
            entry.target,
            setTimeout(() => {
              timers.current.delete(entry.target);
              markSeen(tid);
            }, SEEN_AFTER_MS),
          );
        }
      },
      { threshold: [0, SHOWN_RATIO] },
    );
  }, [tracker, markSeen]);

  useEffect(
    () => () => {
      observer?.disconnect();
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
      watched.current.clear();
    },
    [observer],
  );

  const watch = useCallback(
    (node: HTMLElement, tid: Id) => {
      if (!observer) return () => {};
      watched.current.set(node, tid);
      observer.observe(node);
      return () => {
        observer.unobserve(node);
        watched.current.delete(node);
        const timer = timers.current.get(node);
        if (timer) clearTimeout(timer);
        timers.current.delete(node);
      };
    },
    [observer],
  );

  return useMemo(
    () => (tracker ? { fresh, watch, opened: markSeen } : null),
    [tracker, fresh, watch, markSeen],
  );
}
