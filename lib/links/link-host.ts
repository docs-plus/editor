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
  copyToClipboard,
  focusPreviewFromKeyboard,
  openPreviewHyperlink,
  openPreviewPopover,
} from "@docs.plus/extension-hyperlink";
import type { Editor } from "@tiptap/core";

import { findTocAnchor } from "@/extensions/table-of-contents/table-of-contents-items";
import type { ScrollBlock } from "@/lib/heading-navigation";
import {
  CHIP_COPY,
  chipDisplay,
  createDocChip,
  type DocChipHandle,
  insertDocChip,
  inTitle,
  stopCapturing,
} from "@/lib/links/doc-chip";
import { DOC_CHIP } from "@/lib/links/doc-chip-node";
import { isOurScheme, isWebLink, parseDocLink } from "@/lib/links/doc-link";
import { trackLinkGestures } from "@/lib/links/gestures";
import { type LinkCardModel, sheetGroups } from "@/lib/links/link-card";
import { LINK_COPY } from "@/lib/links/link-copy";
import {
  linkDetails,
  type PeekLink,
  snapshotDetails,
} from "@/lib/links/link-details";
import {
  linkRangeAt,
  removeLinkAt,
  replaceLinkText,
} from "@/lib/links/link-edits";
import type { LinkHost } from "@/lib/links/link-host-types";
import {
  createDocLinkHovercard,
  hereHeading,
  linkTextOf,
} from "@/lib/links/link-hovercard";
import { createLinkIcon, refreshLinkIcons } from "@/lib/links/link-icon";
import { trackLinkLongPress } from "@/lib/links/link-long-press";
import { createLinkPicker, type LinkPickerDeps } from "@/lib/links/link-picker";
import {
  createLinkPopovers,
  docLinkPreview,
  type LinkPopoverDeps,
} from "@/lib/links/link-preview";
import type { OpenLinkSheet } from "@/lib/links/link-sheet-types";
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
  /**
   * `LibraryIndex.subscribe`: lets a paste wait for a loading index
   * (§4.2a C5). Absent: pastes never wait.
   */
  subscribe?(listener: () => void): () => void;
  /** Whether the first-time paste pill has been shown (§4.2a C5). */
  pasteHintSeen?(): boolean;
  markPasteHintSeen?(): void;
  /** Keys of purged documents, when the host knows any (`resolve.ts`). */
  purgedKeys?(): ReadonlySet<string>;
  /**
   * The link card's snippet and heading when the snapshot lacks them
   * (`link-details.ts`): local storage only, never the network.
   */
  peek?: PeekLink;
  /** The card's Restore (In Trash, editable). */
  restore?(docId: string): void;
  /**
   * Opens the link card as a bottom sheet on a long-press (§4.5a, Phone):
   * `openLinkSheet` from `components/links/link-sheet.tsx`. Without it a
   * long-press does what the platform does.
   */
  openSheet?: OpenLinkSheet;
  /**
   * Smart chips (§4.2a): render `docChip` nodes; `insert` is
   * `NEXT_PUBLIC_DOC_CHIPS` (whether chips may be inserted). Absent: the
   * host's editors don't know chips.
   */
  chips?: { readonly insert: boolean };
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
  /** The chip registry, when the host renders chips. */
  readonly chips: DocChipHandle | null;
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
  // Turn into Chip on a document link's card, hover card and sheet
  // (§4.2a): whole documents and `here#` headings (v1); a heading in
  // another document stays link text (C4).
  const turnIntoChip: LinkPopoverDeps["turnIntoChip"] = deps.chips?.insert
    ? (editor, link) => {
        const href = link.getAttribute("href") ?? "";
        const parsed = parseDocLink(href);
        if (!parsed || (parsed.kind === "doc" && parsed.tocId)) return null;
        // Chips can't go in the title (C-model).
        const range = linkRangeAt(editor, link);
        if (range && inTitle(editor, range.from)) return null;
        return {
          label: "Turn into Chip",
          run: () => {
            const range = linkRangeAt(editor, link);
            if (!range) return deps.announce(LINK_COPY.linkGone);
            const text = editor.state.doc.textBetween(range.from, range.to);
            editor.commands.setTextSelection(range);
            if (insertDocChip(editor, href, text, { spaceAfter: false })) {
              deps.announce(CHIP_COPY.toChip(text));
            }
          },
        };
      }
    : undefined;
  const hovercard = createDocLinkHovercard({
    resolve,
    details: moreDetails,
    follow,
    restore,
    turnIntoChip,
    announce: (message) => deps.announce(message),
  });
  const openSheet = deps.openSheet;
  const stopLongPress = openSheet
    ? trackLinkLongPress(document, {
        accepts: (link) =>
          isOurScheme(link.getAttribute("href") ?? "") &&
          editorOf(link) !== null,
        onLongPress: (link) => {
          const request = sheetRequest(link, {
            resolve,
            follow,
            restore,
            turnIntoChip,
            announce: (message) => deps.announce(message),
            snapshotDetails: (state) =>
              snapshotDetails(deps.getSnapshot(), state),
            moreDetails: deps.peek ? moreDetails : undefined,
          });
          if (request) openSheet(request);
        },
      })
    : () => {};
  const subscribe = deps.subscribe;
  const indexPending = subscribe
    ? (timeoutMs: number) => {
        if (deps.getSnapshot().ready !== false) return null;
        return new Promise<void>((settle) => {
          let unsubscribe = () => {};
          const done = () => {
            clearTimeout(timer);
            unsubscribe();
            settle();
          };
          const timer = setTimeout(done, timeoutMs);
          unsubscribe = subscribe(() => {
            if (deps.getSnapshot().ready !== false) done();
          });
        });
      }
    : undefined;
  // Smart chips (§4.2a): the node, its view and its card, with the card's
  // Remove Link and Turn into Link acting on the chip.
  const chips = deps.chips
    ? createDocChip({
        resolve,
        follow,
        insertEnabled: deps.chips.insert,
        indexPending,
        pasteHintSeen: deps.pasteHintSeen,
        markPasteHintSeen: deps.markPasteHintSeen,
        announce: (message, options) => deps.announce(message, options),
        openCard: (editor, anchor, href, pos) => {
          const chipAt = () => {
            const node = editor.state.doc.nodeAt(pos);
            return node?.type.name === DOC_CHIP && node.attrs.href === href
              ? node
              : null;
          };
          const card = docLinkPreview(
            {
              editor,
              attrs: { href } as never,
              chip: {
                label: String(chipAt()?.attrs.label ?? ""),
                // The label stays as text; says so when it differs from
                // the title the chip showed (§4.2a Announcements).
                remove: () => {
                  const node = chipAt();
                  if (!node) return deps.announce(LINK_COPY.linkGone);
                  const label = String(node.attrs.label || "Document");
                  const shown = chipDisplay(resolve(href), label, () => null);
                  editor
                    .chain()
                    .insertContentAt(
                      { from: pos, to: pos + node.nodeSize },
                      { type: "text", text: label },
                    )
                    .run();
                  deps.announce(
                    shown.text === label
                      ? CHIP_COPY.removed(label)
                      : CHIP_COPY.removedRelabel(label),
                  );
                },
                turnInto: deps.chips?.insert
                  ? {
                      label: "Turn into Link",
                      run: () => {
                        const node = chipAt();
                        const mark = editor.schema.marks.hyperlink;
                        if (!node || !mark) {
                          return deps.announce(LINK_COPY.linkGone);
                        }
                        const shown = chipDisplay(
                          resolve(href),
                          String(node.attrs.label ?? ""),
                          () => null,
                        );
                        stopCapturing(editor);
                        editor.view.dispatch(
                          editor.state.tr.replaceWith(
                            pos,
                            pos + node.nodeSize,
                            editor.schema.text(shown.text, [
                              mark.create({ href }),
                            ]),
                          ),
                        );
                        stopCapturing(editor);
                        deps.announce(CHIP_COPY.toLink(shown.text));
                      },
                    }
                  : undefined,
              },
            },
            {
              resolve,
              follow,
              details: (state) => snapshotDetails(deps.getSnapshot(), state),
              moreDetails: deps.peek ? moreDetails : undefined,
              restore,
              announce: (message) => deps.announce(message),
            },
          );
          openPreviewPopover(anchor, card);
          // Keyboard and click alike: focus the first action, never Remove
          // Link (Q4); Esc returns to the text.
          focusPreviewFromKeyboard(() => editor.commands.focus());
        },
      })
    : null;

  const host: LinkHost = Object.freeze({
    ...(chips ? { extensions: [chips.extension] } : {}),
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
      turnIntoChip,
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
          chips: deps.chips?.insert === true,
        }),
    }),
    // The same card on hover; `shouldShow` keeps web links out.
    hovercard: hovercard.options,
  });
  return {
    host,
    chips,
    refreshIcons: (root) => {
      refreshLinkIcons(root, resolve);
      chips?.refresh();
    },
    dispose: () => {
      gestures.dispose();
      hovercard.dispose();
      stopLongPress();
    },
  };
}

/** The editor a link renders in (Tiptap keeps it on its view's DOM). */
function editorOf(link: Element): Editor | null {
  const dom = link.closest(".ProseMirror") as
    | (HTMLElement & { editor?: Editor })
    | null;
  const editor = dom?.editor;
  return editor && !editor.isDestroyed ? editor : null;
}

interface SheetDeps {
  announce(message: string): void;
  resolve(href: string): LinkState | null;
  follow(href: string, newTab: boolean): void;
  restore?(docId: string): void;
  turnIntoChip?: LinkPopoverDeps["turnIntoChip"];
  snapshotDetails(state: LinkState): ReturnType<typeof snapshotDetails>;
  moreDetails?(state: LinkState): ReturnType<typeof linkDetails>;
}

/** The phone sheet's request for one long-pressed link. */
function sheetRequest(link: HTMLAnchorElement, deps: SheetDeps) {
  const editor = editorOf(link);
  const href = link.getAttribute("href");
  if (!editor || !href) return null;
  const state = deps.resolve(href) ?? ({ state: "invalid" } as const);
  const editable = editor.isEditable;
  const model: LinkCardModel = {
    state,
    linkText: linkTextOf(link),
    details:
      state.state === "here"
        ? { path: [], heading: hereHeading(editor, state.tocId) }
        : (deps.snapshotDetails(state) ?? { path: [] }),
  };
  const restore = deps.restore;
  const handlers = {
    open: (newTab: boolean) => deps.follow(href, newTab),
    copy: () => {
      void copyToClipboard(href);
    },
    restore:
      state.state === "in_trash" && restore
        ? () => restore(state.docId)
        : undefined,
    turnInto: (editable && deps.turnIntoChip?.(editor, link)) || undefined,
    useCurrentTitle: editable
      ? (title: string) => {
          if (!replaceLinkText(editor, link, title))
            deps.announce(LINK_COPY.linkGone);
        }
      : undefined,
    removeLink: editable
      ? () => {
          if (!removeLinkAt(editor, link)) deps.announce(LINK_COPY.linkGone);
        }
      : undefined,
  };
  const page =
    editor.view.dom.closest<HTMLElement>(".app-shell, .dk-shell, .h-app") ??
    (editor.view.dom as HTMLElement);
  return {
    model,
    actionsFor: (next: LinkCardModel) => sheetGroups(next, handlers, editable),
    // Reading: back to the link. Editing: nowhere, since focusing the
    // editor on a phone raises the keyboard over the page.
    returnFocus: editable ? null : link,
    page,
    moreDetails:
      deps.moreDetails && state.state !== "here"
        ? deps.moreDetails(state)
        : undefined,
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
