/**
 * Assembles the `LinkHost` a host hands the editor (search-linking §4.1):
 * the write gate, `navigate` (§4.3), the state icon (§4.6), and the link
 * card as the preview dialog and the hover card (§4.5a, LK4). Lives in the
 * host's lazy chunk; the editor only passes the object through. `host`
 * keeps its identity for the life of the host (the editor memoizes on it),
 * and reads the index lazily on every call.
 *
 * No `protocols`: the extension's read and write gates take `tinydocy:`
 * through `isAllowedUri` alone, and `protocols` would only teach linkify
 * the scheme, so typed `tinydocy:` text would autolink. Document links are
 * made by the picker, and pasted ones arrive as HTML (LK2).
 */
import {
  buildPreviewOptionsFromAnchor,
  openPreviewHyperlink,
} from "@docs.plus/extension-hyperlink";
import type { Editor } from "@tiptap/core";

import { findTocAnchor } from "@/extensions/table-of-contents/table-of-contents-items";
import type { ScrollBlock } from "@/lib/heading-navigation";
import { isOurScheme, isWebLink, parseDocLink } from "@/lib/links/doc-link";
import { trackLinkGestures } from "@/lib/links/gestures";
import { LINK_COPY } from "@/lib/links/link-copy";
import {
  linkDetails,
  type PeekLink,
  snapshotDetails,
} from "@/lib/links/link-details";
import type { LinkHost } from "@/lib/links/link-host-types";
import { createDocLinkHovercard } from "@/lib/links/link-hovercard";
import { createLinkIcon, refreshLinkIcons } from "@/lib/links/link-icon";
import { createLinkPicker, type LinkPickerDeps } from "@/lib/links/link-picker";
import { createLinkPopovers } from "@/lib/links/link-preview";
import {
  createLinkNavigator,
  type LinkNavigatorDeps,
} from "@/lib/links/navigate";
import {
  type LinkIndexSnapshot,
  type LinkState,
  resolveDocLink,
} from "@/lib/links/resolve";

export interface LinkHostDeps
  extends Pick<LinkPickerDeps, "loadHeadings" | "hintSeen" | "markHintSeen">,
    Pick<
      LinkNavigatorDeps,
      | "openDocument"
      | "goToHeadingHere"
      | "openExternal"
      | "announce"
      | "getSource"
      | "onFollow"
    > {
  /** The current library snapshot (`LibraryIndex.snapshot()`). */
  getSnapshot(): LinkIndexSnapshot;
  /** Keys of purged documents, when the host knows any (`resolve.ts`). */
  purgedKeys?(): ReadonlySet<string>;
  /**
   * The link card's snippet and heading when the snapshot lacks them
   * (`link-details.ts`): local storage only, never the network.
   */
  peek?: PeekLink;
  /** The card's Restore (In Trash, editable). */
  restore?(docId: string): void;
}

/**
 * Only valid document links and web links (`isWebLink`: https, http,
 * mailto) can be written, pasted, rendered live or opened.
 */
export function isAllowedLinkUri(uri: string): boolean {
  // Called with the URI alone too (the editor's paste and render checks),
  // so it never reads the extension's context; the extension's own
  // safety gate still runs first where it applies.
  return isOurScheme(uri) ? parseDocLink(uri) !== null : isWebLink(uri);
}

/**
 * Opens the preview card (our `docLinkPreview`, through the editor's
 * `popovers`) under the link a follow landed on, so a link that can't open
 * says why in place (search-linking §4.6). False, so the navigator
 * announces instead, when there is no clicked link (a keyboard follow), no
 * live source editor, the link isn't in that editor or isn't this href (a
 * stale gesture), or the editor has no Hyperlink extension.
 */
function showPreviewAt(
  href: string,
  anchor: Element | null,
  editor: Editor | undefined,
): boolean {
  if (!(anchor instanceof HTMLAnchorElement) || !editor) return false;
  if (editor.isDestroyed || !editor.view.dom.contains(anchor)) return false;
  if (anchor.getAttribute("href") !== href) return false;
  try {
    return openPreviewHyperlink(
      buildPreviewOptionsFromAnchor({ editor, link: anchor }),
    );
  } catch {
    return false; // Hyperlink isn't registered on this editor.
  }
}

export interface LinkHostHandle {
  /** Created once; pass it to every editor as is. */
  readonly host: LinkHost;
  /**
   * Redraws the link icons under `root` (an editor's `view.dom`) after the
   * index changes; the extension only draws them when a link renders.
   */
  refreshIcons(root: ParentNode): void;
  dispose(): void;
}

export function createLinkHost(deps: LinkHostDeps): LinkHostHandle {
  const gestures = trackLinkGestures(window);
  const resolve = (href: string) =>
    resolveDocLink(href, {
      snapshot: deps.getSnapshot(),
      purgedKeys: deps.purgedKeys?.(),
    });
  const navigate = createLinkNavigator({
    resolve,
    openDocument: (docId, opts) => deps.openDocument(docId, opts),
    goToHeadingHere: (tocId) => deps.goToHeadingHere(tocId),
    openExternal: (href, opts) => deps.openExternal(href, opts),
    announce: (message) => deps.announce(message),
    showPreview: (href) =>
      showPreviewAt(href, gestures.lastAnchor(), deps.getSource?.()?.editor),
    wantsNewTab: gestures.wantsNewTab,
    lastAnchor: gestures.lastAnchor,
    getSource: () => deps.getSource?.() ?? null,
    // Only when the host listens: the source position costs a DOM read.
    onFollow: deps.onFollow && ((event) => deps.onFollow?.(event)),
  });
  // The card's Open and Open in New Tab mean exactly that.
  const follow = (href: string, newTab: boolean) =>
    navigate(href, { newTab, exact: true });
  const moreDetails = (state: LinkState) =>
    linkDetails(deps.getSnapshot(), state, deps.peek);
  const restore = deps.restore && ((docId: string) => deps.restore?.(docId));
  const hovercard = createDocLinkHovercard({
    resolve,
    details: moreDetails,
    follow,
    restore,
    announce: (message) => deps.announce(message),
  });
  const host: LinkHost = Object.freeze({
    isAllowedUri: isAllowedLinkUri,
    navigate,
    linkIcon: createLinkIcon(resolve),
    // Document links get the link card as their preview dialog (never the
    // href or key); web links keep the package's popovers.
    popovers: createLinkPopovers({
      resolve,
      follow,
      details: (state) => snapshotDetails(deps.getSnapshot(), state),
      moreDetails: deps.peek ? moreDetails : undefined,
      restore,
      announce: (message) => deps.announce(message),
      // ⌘K lists documents and this document's headings (LK2).
      createHyperlink: (options) =>
        createLinkPicker(options, {
          getLibrary: () => {
            const snapshot = deps.getSnapshot();
            return {
              items: snapshot.items,
              folders: snapshot.folders ?? [],
            };
          },
          currentDocId: (editor) => {
            const source = deps.getSource?.();
            return source && source.editor === editor ? source.docId : null;
          },
          loadHeadings: deps.loadHeadings,
          announce: (message, options) => deps.announce(message, options),
          hintSeen: deps.hintSeen,
          markHintSeen: deps.markHintSeen,
        }),
    }),
    // The same card on hover; `shouldShow` keeps web links out.
    hovercard: hovercard.options,
  });
  return {
    host,
    refreshIcons: (root) => {
      refreshLinkIcons(root, resolve);
    },
    dispose: () => {
      gestures.dispose();
      hovercard.dispose();
    },
  };
}

export interface OpenAtHeadingOptions {
  /** The target document's title, for "Opened Q4 budget, at Travel." */
  readonly title: string;
  /** `goToHeading` from `lib/heading-navigation` (injected for tests). */
  goToHeading(editor: Editor, id: string, block: ScrollBlock): boolean;
  announce(message: string): void;
  /**
   * Settles at the editor's first server sync. A heading missing from the
   * device copy is looked up once more after it before "section removed".
   */
  readonly waitForSync?: Promise<unknown>;
}

/**
 * After the target document's editor mounts, goes to the linked heading
 * (`goToHeading(editor, tocId, "start")`, §4.3) and makes the follow's one
 * announcement (§8): where it landed, or, when the heading is gone, that
 * the section was removed while the document stays at the top (§4.4). The
 * heading is looked up in the live document; one frame after
 * `goToHeading` scrolls, it is put at the top again, since lazily laid out
 * blocks above it can still change height. Announces nothing if the
 * editor is destroyed while it waits.
 */
export async function openAtHeading(
  editor: Editor,
  tocId: string,
  opts: OpenAtHeadingOptions,
): Promise<boolean> {
  let anchor = findTocAnchor(editor.state.doc, tocId);
  if (!anchor && opts.waitForSync) {
    // A failed sync reads like a sync without the heading.
    await opts.waitForSync.catch(() => {});
    if (editor.isDestroyed) return false;
    anchor = findTocAnchor(editor.state.doc, tocId);
  }
  if (!anchor || !opts.goToHeading(editor, tocId, "start")) {
    opts.announce(LINK_COPY.headingRemoved);
    return false;
  }
  opts.announce(LINK_COPY.opened(opts.title, anchor.node.textContent.trim()));
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      const current = findTocAnchor(editor.state.doc, tocId);
      const dom = current && editor.view.nodeDOM(current.pos);
      if (dom instanceof HTMLElement) dom.scrollIntoView({ block: "start" });
    }),
  );
  return true;
}
