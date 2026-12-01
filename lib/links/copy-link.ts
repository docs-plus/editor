/**
 * Copying document links (search-linking §4.2, LK2): Copy Link to Document
 * writes the link as HTML, so pasting it into another document makes a
 * link (pasted `tinydocy:` text never autolinks, §4.1), plus the href as
 * plain text. A `here#` link copied out of its document becomes
 * `doc/<key>#` (Q8 exit criteria), since `here` means "this document" only
 * inside it.
 */
import { docHref, parseDocLink } from "@/lib/links/doc-link";

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** `<a href>text</a>`, escaped. */
export function linkHtml(href: string, text: string): string {
  return `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
}

/**
 * Writes the link to the clipboard as HTML and plain text; falls back to
 * plain text where `ClipboardItem` isn't available. False when both fail.
 */
export async function copyDocLink(
  href: string,
  text: string,
): Promise<boolean> {
  const clipboard =
    typeof navigator === "undefined" ? null : navigator.clipboard;
  if (!clipboard) return false;
  try {
    if (typeof ClipboardItem !== "undefined" && clipboard.write) {
      await clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([linkHtml(href, text)], { type: "text/html" }),
          "text/plain": new Blob([href], { type: "text/plain" }),
        }),
      ]);
      return true;
    }
  } catch {
    // Fall through to plain text.
  }
  try {
    await clipboard.writeText(href);
    return true;
  } catch {
    return false;
  }
}

const HERE_HREF = /(href=)(["'])tinydocy:here#([0-9a-f-]{36})\2/g;

/**
 * Copied HTML with each `here#` link pointed at `key`'s document instead,
 * so it still finds its heading once pasted elsewhere. Other links and
 * text are left as they are.
 */
export function hereLinksOut(html: string, key: string): string {
  return html.replace(
    HERE_HREF,
    (match, attr: string, quote: string, tocId: string) => {
      const href = docHref(key, tocId);
      return parseDocLink(href) ? `${attr}${quote}${href}${quote}` : match;
    },
  );
}
