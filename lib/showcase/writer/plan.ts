/**
 * Everything the seed will write, built and checked before any connection:
 * ids, resolved references, the documents as the sandbox will read them
 * back, and the comment threads anchored on a copy. `--dry-run` prints
 * this and stops.
 */
import type { JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";

import { jsonToYDoc } from "@/lib/headless/headless-schema";
import type { Showcase } from "@/lib/showcase/types";
import { buildThreadEntries } from "@/lib/showcase/writer/comments";
import {
  prepareDocument,
  sandboxProblems,
} from "@/lib/showcase/writer/document";
import {
  isShowcaseNamespace,
  isShowcaseSlug,
  showcaseDocId,
} from "@/lib/showcase/writer/ids";
import {
  headingIdsOf,
  type RefTarget,
  resolveReferences,
  sandboxDocUrl,
} from "@/lib/showcase/writer/references";
import { MAX_TAB_TITLE_LENGTH } from "@/lib/tab-entry";

export interface PlannedDoc {
  slug: string;
  id: string;
  title: string;
  /** The document's sandbox link. */
  url: string;
  node: PMNode;
  /** What the sandbox reads back once the document is stored. */
  canonical: JSONContent;
  /** Encoded size of the document on its own (a fresh Y.Doc). */
  bytes: number;
  links: number;
  chips: number;
  /** Threads built and anchored on a copy; never written to the sandbox. */
  threads: number;
  replies: number;
}

export interface ShowcasePlan {
  premise: string;
  namespace: string;
  site: string;
  docs: PlannedDoc[];
}

/** Thrown with every problem found, so one run lists them all. */
export class ShowcasePlanError extends Error {
  constructor(readonly problems: string[]) {
    super(`the showcase can't be seeded:\n  - ${problems.join("\n  - ")}`);
    this.name = "ShowcasePlanError";
  }
}

/** A `http:`/`https:` origin, or null. */
export function siteOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

export function planShowcase(
  showcase: Showcase,
  { namespace, site }: { namespace: string; site: string },
): ShowcasePlan {
  const problems: string[] = [];
  const origin = siteOrigin(site);
  if (!origin)
    problems.push(`site ${JSON.stringify(site)} is not an http(s) origin`);
  if (!isShowcaseNamespace(namespace))
    problems.push(
      `namespace ${JSON.stringify(namespace)}: use a-z, 0-9 and "-", at most 32 characters`,
    );
  if (showcase.docs.length === 0)
    problems.push("the showcase has no documents");

  const seen = new Set<string>();
  for (const doc of showcase.docs) {
    if (!isShowcaseSlug(doc.slug))
      problems.push(`slug ${JSON.stringify(doc.slug)}: use a-z, 0-9 and "-"`);
    if (seen.has(doc.slug)) problems.push(`slug "${doc.slug}" is used twice`);
    seen.add(doc.slug);
    if (!doc.title.trim() || doc.title.length > MAX_TAB_TITLE_LENGTH)
      problems.push(
        `${doc.slug}: the title must be 1–${MAX_TAB_TITLE_LENGTH} characters`,
      );
  }
  const personIds = new Set(showcase.people.map((p) => p.id));
  if (personIds.size !== showcase.people.length)
    problems.push("two people share an id");
  if (problems.length || !origin) throw new ShowcasePlanError(problems);

  const targets = new Map<string, RefTarget>(
    showcase.docs.map((doc) => [
      doc.slug,
      {
        id: showcaseDocId(namespace, doc.slug),
        title: doc.title,
        headingIds: headingIdsOf(doc.content),
      },
    ]),
  );

  const docs: PlannedDoc[] = [];
  for (const doc of showcase.docs) {
    const id = showcaseDocId(namespace, doc.slug);
    const resolved = resolveReferences(doc.content, {
      slug: doc.slug,
      targets,
      site: origin,
    });
    problems.push(...resolved.problems);
    if (resolved.problems.length) continue;
    let prepared: ReturnType<typeof prepareDocument>;
    try {
      prepared = prepareDocument(resolved.content);
    } catch (error) {
      problems.push(
        `${doc.slug}: doesn't fit the editor's schema: ${(error as Error).message}`,
      );
      continue;
    }
    const sandbox = sandboxProblems(doc.slug, doc.title, prepared.node);
    problems.push(...sandbox);

    // Threads are anchored on a copy of the document as it will be stored.
    const copy = jsonToYDoc(prepared.canonical);
    const comments = doc.comments ?? [];
    const threads = buildThreadEntries(copy, {
      namespace,
      docId: id,
      slug: doc.slug,
      comments,
      people: showcase.people,
    });
    copy.destroy();
    problems.push(...threads.problems);

    docs.push({
      slug: doc.slug,
      id,
      title: doc.title,
      url: sandboxDocUrl(origin, id),
      node: prepared.node,
      canonical: prepared.canonical,
      bytes: prepared.bytes,
      links: resolved.links,
      chips: resolved.chips,
      threads: comments.length,
      replies: comments.reduce((n, c) => n + (c.replies?.length ?? 0), 0),
    });
  }
  if (problems.length) throw new ShowcasePlanError([...new Set(problems)]);
  return { premise: showcase.premise, namespace, site: origin, docs };
}
