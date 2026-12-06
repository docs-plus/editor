import type { JSONContent } from "@tiptap/core";

/**
 * The showcase seed's contract (spec: docs/superpowers/specs/2026-12-06-showcase-seed.md).
 *
 * The content side (`lib/showcase/content/`) describes a cohesive set of
 * documents as data; the writer side (`lib/showcase/writer/`,
 * `scripts/seed-showcase.ts`) turns them into Yjs documents on a Hocus
 * server and lists them as sandbox tabs. Neither side imports the other's
 * internals: only this file.
 *
 * Pure data, no I/O: the same input always gives the same JSON, so a
 * re-seed restores the showcase exactly.
 */

/** A stable, URL-safe key for one showcase document (`launch-plan`). */
export type ShowcaseSlug = string;

/** A fictional person in the story: comment authors and named owners. */
export interface ShowcasePerson {
  /** Stable key (`maya`), used by comments. */
  id: string;
  /** Display name (`Maya Okafor`). */
  name: string;
  /** Caret and avatar colour, a hex `#rrggbb` from the app's palette. */
  color: string;
}

/**
 * A reference to another showcase document (or a heading in it) that the
 * writer resolves to the real document id once it knows it. Content puts
 * {@link showcaseHref} in a hyperlink's `href`, and a doc chip's target
 * attributes; the writer rewrites every `showcase:` reference before the
 * document is written, and refuses one it can't resolve.
 */
export const SHOWCASE_REF_SCHEME = "showcase:";

/** `showcase:<slug>` or `showcase:<slug>#<headingId>`. */
export function showcaseHref(slug: ShowcaseSlug, headingId?: string): string {
  return `${SHOWCASE_REF_SCHEME}${slug}${headingId ? `#${headingId}` : ""}`;
}

/** One comment thread, anchored to an exact quote in its document. */
export interface ShowcaseComment {
  /**
   * The exact text the thread is anchored to. It must occur exactly once
   * in the document's text (the writer refuses an ambiguous or missing
   * quote) and must not cross a block boundary.
   */
  quote: string;
  author: ShowcasePerson["id"];
  body: string;
  replies?: { author: ShowcasePerson["id"]; body: string }[];
  resolved?: boolean;
}

/** One document of the showcase. */
export interface ShowcaseDoc {
  slug: ShowcaseSlug;
  /** The tab title; also the document's first heading (title-first schema). */
  title: string;
  /**
   * The ProseMirror JSON (`type: "doc"`), valid against the app's schema
   * (`lib/headless/headless-schema.ts`): title heading first, stable
   * heading ids, cross-document references as {@link showcaseHref}.
   */
  content: JSONContent;
  comments?: ShowcaseComment[];
}

/** The whole showcase, in tab order (after Playground, which stays first). */
export interface Showcase {
  /** The story's one-line premise, printed by the seed command. */
  premise: string;
  people: ShowcasePerson[];
  docs: ShowcaseDoc[];
}
