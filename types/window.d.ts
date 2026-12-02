import type { Editor } from "@tiptap/react";

declare global {
  interface Window {
    /** Exposed in dev mode for Playwright E2E tests. */
    __tiptap_editor?: Editor;
    /** Dev-only Playwright hook: React commits that re-rendered the toolbar. */
    __toolbarCommits?: number;
    /** Dev-only Playwright hook: Profiler `actualDuration` of each toolbar update. */
    __toolbarRenderMs?: number[];
    /** Dev-only Playwright hook: set before boot to render without the toolbar. */
    __TOOLBAR_OFF?: boolean;
    /**
     * Dev-only Playwright hook: set before boot to mount comments on the
     * sandbox's editor (dark on the web), as a Local document; `"view"`
     * mounts them for a view-link holder.
     */
    __COMMENTS_TEST?: boolean | "view";
    /**
     * Dev-only Playwright hook: with `__COMMENTS_TEST`, give the comments
     * a New dot record (desktop only otherwise), kept in
     * `__commentsSeenRecord` for this page.
     */
    __COMMENTS_SEEN?: boolean;
    __commentsSeenRecord?: import("@/lib/comments/seen").SeenRecord;
    /** Dev-only Playwright hook: load the comments controller and seed threads. */
    __comments?: {
      ready(): Promise<boolean>;
      /** Writes up to `count` threads; returns how many it wrote. */
      seed(count: number): number;
      /** Changes this page made to the comments map since boot (view: 0). */
      localCommentWrites(): number;
      /** Redraws the highlights now, synchronously (after `ready()`). */
      redraw(): void;
    };
  }
}
