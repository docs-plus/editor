/**
 * Resolves the content's `showcase:<slug>[#headingId]` references
 * (`lib/showcase/types.ts`) to real sandbox links, and turns smart chips
 * into links: the sandbox's Hocus refuses `docChip` (a library-only node,
 * `LIBRARY_NODE_NAMES`), and its links must be web links (`isWebLink`).
 */
import type { JSONContent } from "@tiptap/core";

import { DOC_CHIP } from "@/lib/links/doc-chip-node";
import { SHOWCASE_REF_SCHEME, type ShowcaseSlug } from "@/lib/showcase/types";

const HYPERLINK = "hyperlink";

/** What a reference may point at. */
export interface RefTarget {
  id: string;
  title: string;
  /** The `data-toc-id`s of the document's headings. */
  headingIds: ReadonlySet<string>;
}

export interface ResolveContext {
  /** The document being resolved, for messages. */
  slug: ShowcaseSlug;
  targets: ReadonlyMap<ShowcaseSlug, RefTarget>;
  /** The sandbox's public origin (`--site`). */
  site: string;
}

export interface Resolved {
  content: JSONContent;
  /** Hyperlink hrefs rewritten. */
  links: number;
  /** Chips turned into linked text. */
  chips: number;
  /** Everything that can't be resolved; the document is refused if any. */
  problems: string[];
}

/**
 * The sandbox link to a document (and a heading in it): `?doc=<id>` opens
 * that tab, `#<data-toc-id>` scrolls to the heading.
 */
export function sandboxDocUrl(
  site: string,
  id: string,
  headingId?: string | null,
): string {
  const url = new URL("/", site);
  url.searchParams.set("doc", id);
  if (headingId) url.hash = headingId;
  return url.toString();
}

/** `showcase:<slug>[#heading]` as its parts, or null for any other href. */
export function parseShowcaseRef(
  href: unknown,
): { slug: string; headingId: string | null } | null {
  if (typeof href !== "string" || !href.startsWith(SHOWCASE_REF_SCHEME))
    return null;
  const rest = href.slice(SHOWCASE_REF_SCHEME.length);
  const hash = rest.indexOf("#");
  return hash < 0
    ? { slug: rest, headingId: null }
    : { slug: rest.slice(0, hash), headingId: rest.slice(hash + 1) || null };
}

/** The `data-toc-id` of every heading in a document's JSON. */
export function headingIdsOf(content: JSONContent): Set<string> {
  const ids = new Set<string>();
  const visit = (node: JSONContent) => {
    const id = node.attrs?.["data-toc-id"];
    if (node.type === "heading" && typeof id === "string" && id) ids.add(id);
    for (const child of node.content ?? []) visit(child);
  };
  visit(content);
  return ids;
}

/** Every string attribute that still holds a `showcase:` reference. */
function leftoverRefs(node: JSONContent, out: string[]): void {
  const scan = (attrs: Record<string, unknown> | undefined, where: string) => {
    for (const [key, value] of Object.entries(attrs ?? {})) {
      if (typeof value === "string" && value.startsWith(SHOWCASE_REF_SCHEME))
        out.push(`${where}.${key} = ${value}`);
    }
  };
  scan(node.attrs, node.type ?? "node");
  for (const mark of node.marks ?? []) scan(mark.attrs, mark.type);
  for (const child of node.content ?? []) leftoverRefs(child, out);
}

/**
 * A copy of `content` with every reference resolved and every chip turned
 * into its label (or its target's title) linked to the same target.
 */
export function resolveReferences(
  content: JSONContent,
  { slug, targets, site }: ResolveContext,
): Resolved {
  const problems: string[] = [];
  let links = 0;
  let chips = 0;

  const resolve = (href: unknown, what: string) => {
    const ref = parseShowcaseRef(href);
    if (!ref) {
      problems.push(
        `${slug}: ${what} ${JSON.stringify(href)} is not a showcase: reference`,
      );
      return null;
    }
    const target = targets.get(ref.slug);
    if (!target) {
      problems.push(
        `${slug}: ${what} points at unknown document "${ref.slug}"`,
      );
      return null;
    }
    if (ref.headingId && !target.headingIds.has(ref.headingId)) {
      problems.push(
        `${slug}: ${what} points at heading "${ref.headingId}", which "${ref.slug}" doesn't have`,
      );
      return null;
    }
    return { href: sandboxDocUrl(site, target.id, ref.headingId), target };
  };

  const visit = (node: JSONContent): JSONContent => {
    if (node.type === DOC_CHIP) {
      const resolved = resolve(node.attrs?.href, "chip");
      if (!resolved) return node;
      chips += 1;
      const label =
        typeof node.attrs?.label === "string" ? node.attrs.label.trim() : "";
      return {
        type: "text",
        text: label || resolved.target.title,
        marks: [{ type: HYPERLINK, attrs: { href: resolved.href } }],
      };
    }
    const next: JSONContent = { ...node };
    if (node.marks) {
      next.marks = node.marks.map((mark) => {
        if (mark.type !== HYPERLINK || !parseShowcaseRef(mark.attrs?.href))
          return mark;
        const resolved = resolve(mark.attrs?.href, "link");
        if (!resolved) return mark;
        links += 1;
        return { ...mark, attrs: { ...mark.attrs, href: resolved.href } };
      });
    }
    if (node.content) next.content = node.content.map(visit);
    return next;
  };

  const resolved = visit(content);
  const leftovers: string[] = [];
  leftoverRefs(resolved, leftovers);
  // Ones `resolve` already reported stay there; anything else is new.
  if (problems.length === 0)
    for (const leftover of leftovers)
      problems.push(`${slug}: unresolved reference at ${leftover}`);
  return { content: resolved, links, chips, problems };
}
