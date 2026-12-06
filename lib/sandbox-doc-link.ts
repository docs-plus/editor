/**
 * Links to a sandbox document: `<origin>/?doc=<documentId>#<headingId>`
 * (search-linking design §4.8). Pure, so the page-load check and the
 * hyperlink click share one reading. Only an absolute URL on the sandbox's
 * own origin, with no userinfo, at `/`, with exactly one `doc` value
 * counts, and only `doc` (and the fragment, as a heading id) is read. The
 * id must pass the app's own rules (the Playground, or a valid user
 * document id, at most 64 characters); nothing here creates, reopens or
 * restores a document.
 */
import { PLAYGROUND_ID } from "@/lib/constants";
import { isValidUserDocumentId } from "@/lib/security/doc-id-validator";

export const DOC_PARAM = "doc";

/** A heading's `data-toc-id`: a UUID, or a seeded slug. */
const HEADING_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface SandboxDocTarget {
  readonly docId: string;
  /** The heading to land on, null for the document's top. */
  readonly headingId: string | null;
}

/** The URL when `href` is a sandbox page on `origin` carrying `doc`. */
function sandboxUrl(href: string, origin: string): URL | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  // Userinfo doesn't change the origin, but no link of ours carries one.
  return url.origin === origin &&
    !url.username &&
    !url.password &&
    url.pathname === "/" &&
    url.searchParams.has(DOC_PARAM)
    ? url
    : null;
}

function targetOf(url: URL): SandboxDocTarget | null {
  const ids = url.searchParams.getAll(DOC_PARAM);
  const docId = ids[0] ?? "";
  if (
    ids.length !== 1 ||
    (docId !== PLAYGROUND_ID && !isValidUserDocumentId(docId))
  ) {
    return null;
  }
  const hash = url.hash.slice(1);
  return { docId, headingId: HEADING_ID.test(hash) ? hash : null };
}

/**
 * The document a followed link names, or null when it isn't a sandbox
 * document link on `origin` or its id is refused.
 */
export function parseSandboxDocLink(
  href: string,
  origin: string,
): SandboxDocTarget | null {
  const url = sandboxUrl(href, origin);
  return url ? targetOf(url) : null;
}

export interface LandingLink {
  /** Null when the `doc` value is refused: ignore it. */
  readonly target: SandboxDocTarget | null;
  /** The page's path and query without `doc` and the fragment. */
  readonly cleanPath: string;
}

/**
 * What the page was opened with: null without a `doc` parameter (the URL
 * is left alone), else the target and the URL to replace it with.
 */
export function readLandingLink(
  href: string,
  origin: string,
): LandingLink | null {
  const url = sandboxUrl(href, origin);
  if (!url) return null;
  const target = targetOf(url);
  url.searchParams.delete(DOC_PARAM);
  url.hash = "";
  return { target, cleanPath: `${url.pathname}${url.search}` };
}
