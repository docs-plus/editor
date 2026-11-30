/**
 * The What's New pill (onboarding design §1.5, §5.2; OB3): once per minor
 * or major release (main decides, `desktop/main/whats-new-pill.ts`), 10 s
 * after the window's first document is on screen. Never over the welcome
 * sheet or another dialog, and never over another pill: it waits for the
 * next quiet moment in this launch, then gives up until the next launch.
 * It never takes focus. Its action opens Help › What's New.
 */
import {
  announce,
  getNotice,
  type NoticeAction,
  subscribeNotice,
} from "@/lib/announce";

/** After the first document is on screen (§1.5). */
export const WHATS_NEW_DELAY_MS = 10_000;

/** The pill's copy (§5.2). */
export function whatsNewMessage(release: string): string {
  return `TinyDocy is updated to ${release}.`;
}

const quiet = () =>
  getNotice() === null &&
  document.querySelector('[role="dialog"], [role="alertdialog"]') === null;

/**
 * Shows the pill once the moment is quiet; `onShown` records the release
 * as seen. Returns the cancel (the window goes away first).
 */
export function scheduleWhatsNewPill(request: {
  release: string;
  open: () => void;
  onShown: () => void;
  delayMs?: number;
}): () => void {
  let done = false;
  let unsubscribe = () => {};
  let poll: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    done = true;
    unsubscribe();
    if (poll) clearInterval(poll);
  };
  const tryShow = () => {
    if (done || !quiet()) return;
    stop();
    const action: NoticeAction = { label: "What's New", run: request.open };
    announce(whatsNewMessage(request.release), { action });
    request.onShown();
  };
  const timer = setTimeout(() => {
    tryShow();
    if (done) return;
    // A pill or a dialog is up: try when the pill clears, and now and
    // then for a dialog, which says nothing when it closes.
    unsubscribe = subscribeNotice(() => setTimeout(tryShow, 0));
    poll = setInterval(tryShow, 1_000);
  }, request.delayMs ?? WHATS_NEW_DELAY_MS);
  return () => {
    clearTimeout(timer);
    stop();
  };
}

/**
 * The pill, at most once in this window (#285 review): `arm()` starts the
 * 10 s wait the first time the window shows a document and does nothing
 * after, so a document → list → document trip never shows it again or
 * restarts the wait. `dispose()` cancels it with the window.
 */
export function whatsNewOnce(request: {
  release: string;
  open: () => void;
  onShown: () => void;
  delayMs?: number;
}): { arm(): void; dispose(): void } {
  let armed = false;
  let cancel = () => {};
  return {
    arm() {
      if (armed) return;
      armed = true;
      cancel = scheduleWhatsNewPill(request);
    },
    dispose() {
      cancel();
    },
  };
}
