/**
 * The preview dialog for document links (search-linking §4.3 amended,
 * §4.5a): a plain click or Mod-K on a `tinydocy:` link while editing (and
 * Alt+Enter) shows the link card, the same body and footer as the hover
 * card (`link-card.ts`), as a dialog: Open, Copy Link and ⋯, tabbable,
 * with focus on Open (or on the dialog itself when nothing opens). It
 * never shows the href or the key, and document links have no Edit. Web
 * links keep the Hyperlink package's own popovers. Built in the host's
 * chunk and passed to the editor through `linkHost.popovers`.
 */
import {
  type CreateHyperlinkOptions,
  createHyperlinkPopover,
  editHyperlinkPopover,
  getDefaultController,
  type HyperlinkOptions,
  type PreviewHyperlinkOptions,
  previewHyperlinkPopover,
} from "@docs.plus/extension-hyperlink";

import { isOurScheme } from "@/lib/links/doc-link";
import { createLinkCard, type LinkDetails } from "@/lib/links/link-card";
import { LINK_COPY } from "@/lib/links/link-copy";
import {
  removeLinkAt,
  replaceLinkText,
  returningFocus,
} from "@/lib/links/link-edits";
import { hereHeading, linkTextOf } from "@/lib/links/link-hovercard";
import type { LinkState } from "@/lib/links/resolve";

export interface LinkPopoverDeps {
  resolve(href: string): LinkState | null;
  /** Follows the link through the host's `navigate`, exactly as asked. */
  follow(href: string, newTab: boolean): void;
  /** Writes the link to the clipboard; the default uses the Clipboard API. */
  copyText?(text: string): Promise<void>;
  /** The details the snapshot holds now (sync), for the first paint. */
  details?(state: LinkState): LinkDetails | null;
  /** Fills what the snapshot lacks (snippet, heading), later. */
  moreDetails?(state: LinkState): Promise<LinkDetails | null>;
  /** Brings a document back from the Trash. */
  restore?(docId: string): void;
  /** Says what happened when there is nothing to show (the link is gone). */
  announce?(message: string): void;
  /**
   * Turn into Chip for a text link's card (§4.2a), when the host inserts
   * chips; null when this link can't be a chip.
   */
  turnIntoChip?(
    editor: PreviewHyperlinkOptions["editor"],
    link: HTMLAnchorElement,
  ): { readonly label: string; run(): void } | null;
  /**
   * The ⌘K popover (`createLinkPicker`, LK2) when the host has a library;
   * the package's own create popover otherwise.
   */
  createHyperlink?(options: CreateHyperlinkOptions): HTMLElement;
}

/** A smart chip's card (§4.2a): no anchor element, its own edits. */
export interface ChipCardEdits {
  /** The chip's stored label: the card's link text (its accessible name). */
  readonly label: string;
  /** Remove Link: the chip's label stays as plain text. */
  remove(): void;
  /** Turn into Link, when the host inserts chips. */
  turnInto?: { readonly label: string; run(): void };
}

type Popovers = NonNullable<HyperlinkOptions["popovers"]>;

/** The card for one document link, as the preview dialog. */
export function docLinkPreview(
  options: Pick<PreviewHyperlinkOptions, "editor" | "attrs"> & {
    link?: HTMLAnchorElement;
    /** A smart chip's card: its edits instead of the anchor's. */
    chip?: ChipCardEdits;
  },
  deps: LinkPopoverDeps,
): HTMLElement {
  const { editor, link, chip } = options;
  const href = options.attrs.href ?? "";
  const state = deps.resolve(href) ?? ({ state: "invalid" } as const);
  const close = () => getDefaultController().close();
  // Every action closes the card; focus in it goes back to the editor.
  const act = (run: () => unknown) => {
    void returningFocus(card.element, editor, () => {
      close();
      return run();
    });
  };
  const edited = (done: boolean) => {
    if (!done) deps.announce?.(LINK_COPY.linkGone);
  };
  const details = (): LinkDetails | null => {
    if (state.state === "here") {
      return { path: [], heading: hereHeading(editor, state.tocId) };
    }
    return (
      deps.details?.(state) ?? {
        path: state.state === "resolves" ? state.path : [],
      }
    );
  };
  const editable =
    editor.isEditable && (link !== undefined || chip !== undefined);
  const linkText = link ? linkTextOf(link) : (chip?.label ?? "");
  function turnIntoFor() {
    const turn = chip
      ? chip.turnInto
      : link
        ? deps.turnIntoChip?.(editor, link)
        : null;
    return turn
      ? { label: turn.label, run: () => act(() => turn.run()) }
      : undefined;
  }
  const card = createLinkCard(
    { state, linkText, details: details() },
    {
      open: (newTab) => act(() => deps.follow(href, newTab)),
      copy: () => {
        const copy =
          deps.copyText ?? ((text) => navigator.clipboard.writeText(text));
        act(() => copy(href).catch(() => {}));
      },
      restore:
        state.state === "in_trash" && deps.restore
          ? () => act(() => deps.restore?.(state.docId))
          : undefined,
      turnInto: editable ? turnIntoFor() : undefined,
      // A chip shows the live title, so it never offers Use Current Title.
      useCurrentTitle:
        editable && link
          ? (title) => act(() => edited(replaceLinkText(editor, link, title)))
          : undefined,
      removeLink: !editable
        ? undefined
        : chip
          ? () => act(() => chip.remove())
          : link
            ? () => act(() => edited(removeLinkAt(editor, link)))
            : undefined,
    },
    { mode: "dialog", editable },
  );
  // Not the package's `.hyperlink-preview-popover`: its flex row and
  // padding are the web link preview's, not the card's.
  card.element.classList.add("doc-link-preview");
  if (deps.moreDetails && state.state !== "here") {
    void deps.moreDetails(state).then((more) => {
      if (more && card.element.isConnected) {
        card.update({
          state,
          linkText,
          details: more,
        });
      }
    });
  }
  return card.element;
}

/**
 * All three popovers (the `popovers` option replaces them together):
 * document links get `docLinkPreview` for both preview and edit, and web
 * links the package's own.
 */
export function createLinkPopovers(deps: LinkPopoverDeps): Popovers {
  return {
    previewHyperlink: (options) =>
      isOurScheme(options.attrs.href ?? "")
        ? docLinkPreview(options, deps)
        : previewHyperlinkPopover(options),
    editHyperlink: (options) => {
      const href = options.link.getAttribute("href") ?? "";
      return isOurScheme(href)
        ? docLinkPreview(
            {
              editor: options.editor,
              link: options.link,
              attrs: { href } as PreviewHyperlinkOptions["attrs"],
            },
            deps,
          )
        : editHyperlinkPopover(options);
    },
    createHyperlink: (options) =>
      deps.createHyperlink?.(options) ?? createHyperlinkPopover(options),
  };
}
