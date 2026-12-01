/**
 * Links between documents (search-linking design §4.1). Three hrefs:
 * - `tinydocy:doc/<link_key>`: a document in your library;
 * - `tinydocy:doc/<link_key>#<data-toc-id>`: a heading in that document;
 * - `tinydocy:here#<data-toc-id>`: a heading in the document it sits in.
 *
 * `parseDocLink` is strict: anything else is not a document link. Routing
 * uses `isOurScheme`, which is loose on purpose: a `tinydocy:` href that
 * doesn't parse (a later form, odd case, stray whitespace) is still ours,
 * and must never reach `window.open` or `shell.openExternal`;
 * `classifyDocLink` says whether it is a later form or simply invalid.
 */
export const DOC_LINK_SCHEME = "tinydocy";

const DOC_LINK =
  /^tinydocy:(?:doc\/([0-9a-f]{32})|(here))(?:#([0-9a-f-]{36}))?$/;

export type DocLink =
  | {
      readonly kind: "doc";
      readonly key: string;
      readonly tocId: string | null;
    }
  | { readonly kind: "here"; readonly tocId: string };

export function parseDocLink(href: string): DocLink | null {
  const match = DOC_LINK.exec(href);
  if (!match) return null;
  const [, key, here, tocId] = match;
  if (here) return tocId ? { kind: "here", tocId } : null;
  return { kind: "doc", key, tocId: tocId ?? null };
}

/**
 * `later`: exactly lowercase `tinydocy:`, a kind this version doesn't know
 * (`[a-z][a-z0-9-]*`, not `doc` or `here`), then optionally `/`, `#` or `?`
 * and printable ASCII with no spaces, e.g. `tinydocy:folder/abc`.
 */
const LATER_FORM = /^tinydocy:([a-z][a-z0-9-]*)(?:[/#?][!-~]*)?$/;
const KNOWN_KINDS: ReadonlySet<string> = new Set(["doc", "here"]);

/**
 * What an href is to this version (search-linking §4.6): `valid` when it
 * parses; `later` when it is a form a newer TinyDocy may write ("needs a
 * newer version"); `invalid` otherwise: a known kind that doesn't parse
 * (`tinydocy:doc/BAD`), odd case, slashes, stray whitespace or bidi
 * characters, and any href that isn't ours.
 */
export type DocLinkClass = "valid" | "later" | "invalid";

export function classifyDocLink(href: string): DocLinkClass {
  if (parseDocLink(href)) return "valid";
  const kind = LATER_FORM.exec(href)?.[1];
  return kind && !KNOWN_KINDS.has(kind) ? "later" : "invalid";
}

export function docHref(key: string, tocId?: string | null): string {
  return `${DOC_LINK_SCHEME}:doc/${key}${tocId ? `#${tocId}` : ""}`;
}

export function hereHref(tocId: string): string {
  return `${DOC_LINK_SCHEME}:here#${tocId}`;
}

export { isOurScheme } from "@/lib/links/scheme";
/** Web links the app may open or write (`lib/web-link.ts`). */
export { isWebLink } from "@/lib/web-link";
