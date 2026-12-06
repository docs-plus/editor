import {
  isSafeMediaSrc,
  isValidXUrl,
} from "@docs.plus/extension-hypermultimedia";
import type { AnyExtension, Node, NodeViewRenderer } from "@tiptap/core";

import { t } from "@/lib/i18n/t-core";

import { applyMediaLayout, element, lucideIcon } from "./stand-in-dom";

/** What the card can show without asking X: the URL itself. */
export interface XPostLink {
  href: string;
  /** `@handle` from the URL path, or null for `/i/status/…` links. */
  author: string | null;
  /** Host and path, for display. */
  label: string;
}

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
/** Path segments X uses for its own pages, never a user handle. */
const NOT_A_HANDLE = new Set(["i", "intent", "home", "search", "share"]);

/**
 * Reads an X post URL into what the card shows. Only URLs the kit itself
 * accepts as X posts, with an http(s) scheme, qualify: anything else gets
 * no link out.
 */
export function describeXPost(src: unknown): XPostLink | null {
  if (typeof src !== "string" || !isValidXUrl(src) || !isSafeMediaSrc(src)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const [first = ""] = url.pathname.split("/").filter(Boolean);
  const author =
    HANDLE.test(first) && !NOT_A_HANDLE.has(first.toLowerCase())
      ? `@${first}`
      : null;
  return {
    href: url.href,
    author,
    label: `${url.host.replace(/^www\./, "")}${url.pathname.replace(/\/$/, "")}`,
  };
}

/** lucide `external-link`. */
const EXTERNAL_LINK_PATHS = [
  "M15 3h6v6",
  "M10 14 21 3",
  "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
];

/**
 * A button, not an anchor: the Hyperlink extension takes every click on an
 * `<a>` inside the editor for its own link popover. A new window is what
 * the desktop shell opens in the system browser.
 */
function openButton(href: string): HTMLButtonElement {
  const button = element(
    "button",
    "x-link-card__open",
    t("core.xCard.open", "Open on X"),
  );
  button.type = "button";
  button.title = href;
  button.dataset.href = href;
  button.append(lucideIcon(EXTERNAL_LINK_PATHS));
  button.addEventListener("click", () => {
    window.open(href, "_blank", "noopener,noreferrer");
  });
  return button;
}

function renderCard(frame: HTMLElement, src: unknown): void {
  const post = describeXPost(src);
  const body = element("div", "x-link-card__body");
  body.append(
    element("span", "x-link-card__badge", "X"),
    element(
      "span",
      "x-link-card__title",
      post?.author
        ? t("core.xCard.postBy", "Post by {author}", { author: post.author })
        : t("core.xCard.post", "Post on X"),
    ),
  );
  if (post) {
    body.append(element("span", "x-link-card__url", post.label));
    frame.replaceChildren(body, openButton(post.href));
  } else {
    body.append(
      element(
        "span",
        "x-link-card__url",
        t("core.xCard.unsupported", "Unsupported link"),
      ),
    );

    frame.replaceChildren(body);
  }
}

/**
 * View for the kit's `x` node where no X script may run: a static card
 * built from the stored URL alone. It never calls X's oEmbed endpoint or
 * loads widgets.js, and the node, its attributes and its HTML stay the
 * kit's, so the sandbox still shows the full embed.
 */
export const createXLinkCardView: NodeViewRenderer = ({ node }) => {
  // The host takes the kit's layout (its inline `display` and `width`); the
  // frame inside draws the card.
  const dom = element("div", "x-link-card");
  dom.contentEditable = "false";
  dom.dataset.xLinkCard = "";
  const frame = element("div", "x-link-card__frame");
  dom.append(frame);
  let current = node;
  applyMediaLayout(dom, current.attrs, "maxwidth");
  renderCard(frame, current.attrs.src);

  return {
    dom,
    update: (next) => {
      if (next.type !== current.type) return false;
      if (next.attrs.src !== current.attrs.src) {
        renderCard(frame, next.attrs.src);
      }
      applyMediaLayout(dom, next.attrs, "maxwidth");
      current = next;
      return true;
    },
    // Events on the open button are the button's (no node selection on a
    // click, no editor keys while it has focus); the rest are the editor's.
    stopEvent: (event) =>
      event.target instanceof Element &&
      event.target.closest(".x-link-card__open") !== null,
    ignoreMutation: () => true,
  };
};

/**
 * The kit's `x` node drawn as the card: in the desktop app (no X script
 * may run there) and in My documents (its CSP blocks widgets.js, web
 * library §5.5). The stylesheet loads only when this runs: a static import
 * survives tree shaking and would ship the card's CSS to the sandbox.
 */
export function withXLinkCard(x: AnyExtension): Node {
  void import("./x-link-card.scss");
  return (x as Node).extend({ addNodeView: () => createXLinkCardView });
}
