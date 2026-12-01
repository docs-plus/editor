/**
 * The document-link hover card (search-linking §4.5, §4.5a): the Hyperlink
 * extension's `hovercard` option, filled from the local index. The
 * extension owns hover timing (150 ms dwell, open at 500 ms, close 300 ms
 * after leaving, decision L4), the hover bridge, Esc and focus; this file
 * adds no timer of its own.
 *
 * - **Document links only.** `shouldShow` refuses every other href, so a
 *   web link never fetches metadata (a third party would learn what you
 *   read).
 * - **Trigger.** Reading mode and read-only documents: hover. While
 *   editing: hover with Mod held (⌘ on macOS, Ctrl elsewhere), as
 *   Obsidian's editing view does. The extension's `shouldShow` gets no
 *   modifier state, so the host tracks it from window key events; Mod
 *   pressed after the pointer is already on a link re-arms the card on the
 *   next `pointermove` (2.3.0 only starts a card when the pointer enters a
 *   link).
 * - **Pointer only.** The keyboard path is the preview dialog (Mod-K),
 *   which renders the same card (`link-preview.ts`).
 * - **No network.** `fetchMetadata` reads the snapshot and, through the
 *   host's `peek`, local storage.
 *
 * Built in the host's chunk and passed through `linkHost.hovercard`, so the
 * extension registers its plugin when the editor is created (never
 * `registerPlugin` from a lazy chunk).
 */
import {
  getDefaultController,
  type HovercardData,
  type HovercardOptions,
  type HovercardRenderContext,
  hasMod,
} from "@docs.plus/extension-hyperlink";
import type { Editor } from "@tiptap/core";

import { findTocAnchor } from "@/extensions/table-of-contents/table-of-contents-items";
import { isOurScheme } from "@/lib/links/doc-link";
import {
  createLinkCard,
  type LinkCardModel,
  type LinkDetails,
} from "@/lib/links/link-card";
import { LINK_COPY } from "@/lib/links/link-copy";
import {
  removeLinkAt,
  replaceLinkText,
  returningFocus,
} from "@/lib/links/link-edits";
import type { LinkState } from "@/lib/links/resolve";

/** The card data `fetchMetadata` answers with. */
export interface DocLinkCardData extends HovercardData {
  readonly state: LinkState;
  readonly details: LinkDetails | null;
}

export interface DocLinkHovercardDeps {
  resolve(href: string): LinkState | null;
  /** Path, date, snippet and heading for a target (`linkDetails`). */
  details(state: LinkState): Promise<LinkDetails | null>;
  /** Follows exactly as asked (Open in New Tab means a new tab). */
  follow(href: string, newTab: boolean): void;
  /** Brings a document back from the Trash. */
  restore?(docId: string): void;
  /** Turn into Chip for the link (§4.2a), as the dialog has it. */
  turnIntoChip?(
    editor: Editor,
    link: HTMLAnchorElement,
  ): { readonly label: string; run(): void } | null;
  /** Says what happened when there is nothing to show (the link is gone). */
  announce?(message: string): void;
  /** The window the key listeners go on (tests pass their own). */
  target?: Window;
}

export interface DocLinkHovercard {
  readonly options: HovercardOptions<DocLinkCardData>;
  /** True while Mod is held (tests). */
  modHeld(): boolean;
  dispose(): void;
}

/** The text of this document's heading `tocId`, if it exists. */
export function hereHeading(editor: Editor, tocId: string): string | null {
  const anchor = findTocAnchor(editor.state.doc, tocId);
  return anchor ? anchor.node.textContent.trim() : null;
}

/** True when the link sits in an editor that is editing (not reading). */
function inEditableEditor(link: Element): boolean {
  return (
    link.closest(".ProseMirror")?.getAttribute("contenteditable") === "true"
  );
}

/** A link's text: the icon span carries none (the extension's rule). */
export function linkTextOf(link: Element): string {
  return link.textContent ?? "";
}

const isMacPlatform = (win: Window) =>
  /Mac|iP(hone|ad|od)/.test(win.navigator.platform);

export function createDocLinkHovercard(
  deps: DocLinkHovercardDeps,
): DocLinkHovercard {
  const win = deps.target ?? window;
  const mac = isMacPlatform(win);
  let held = false;
  let rearm = false;

  const isModKey = (event: KeyboardEvent) =>
    mac ? event.key === "Meta" : event.key === "Control";
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isModKey(event)) return;
    if (!held && !event.repeat) rearm = true;
    held = true;
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (isModKey(event) || !hasMod(event, mac)) {
      held = false;
      rearm = false;
    }
  };
  const onBlur = () => {
    held = false;
    rearm = false;
  };
  // Mod pressed while the pointer already rests on a link: the extension
  // only starts a card when the pointer enters a link, so leave and enter
  // it again on the next move (its own events, its own timers).
  const onPointerMove = (event: PointerEvent) => {
    if (!rearm || event.pointerType !== "mouse") return;
    rearm = false;
    const link =
      event.target instanceof Element ? event.target.closest("a") : null;
    if (!link || !inEditableEditor(link)) return;
    if (!isOurScheme(link.getAttribute("href") ?? "")) return;
    const init = { bubbles: true, pointerType: "mouse" } as const;
    link.dispatchEvent(
      new PointerEvent("pointerout", { ...init, relatedTarget: null }),
    );
    link.dispatchEvent(new PointerEvent("pointerover", init));
  };
  win.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("keyup", onKeyUp, true);
  win.addEventListener("blur", onBlur);
  win.addEventListener("pointermove", onPointerMove, true);

  const close = () => getDefaultController().close();

  const render = (ctx: HovercardRenderContext<DocLinkCardData>) => {
    const state =
      ctx.state === "data"
        ? ctx.data.state
        : (deps.resolve(ctx.href) ?? ({ state: "invalid" } as const));
    const model: LinkCardModel = {
      state,
      linkText: linkTextOf(ctx.link),
      details:
        ctx.state === "data"
          ? ctx.data.details
          : ctx.state === "empty"
            ? { path: [] }
            : null,
    };
    const { editor, link } = ctx;
    const editable = editor.isEditable;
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
    const turn = editable ? deps.turnIntoChip?.(editor, link) : null;
    const card = createLinkCard(
      model,
      {
        open: (newTab) => {
          if (!newTab) return ctx.open(false);
          act(() => deps.follow(ctx.href, true));
        },
        copy: () => act(() => ctx.copy()),
        restore:
          state.state === "in_trash" && deps.restore
            ? () => act(() => deps.restore?.(state.docId))
            : undefined,
        turnInto: turn
          ? { label: turn.label, run: () => act(() => turn.run()) }
          : undefined,
        useCurrentTitle: editable
          ? (title) => act(() => edited(replaceLinkText(editor, link, title)))
          : undefined,
        removeLink: editable
          ? () => act(() => edited(removeLinkAt(editor, link)))
          : undefined,
        dismiss: () => {
          // Esc with focus in the card (⋯ after its menu closed): focus
          // goes back to the editor, the selection unchanged.
          if (ctx.link.isConnected && !editor.isDestroyed) editor.view.focus();
        },
      },
      { mode: "hover", editable },
    );
    return { element: card.element, destroy: card.destroy };
  };

  const options: HovercardOptions<DocLinkCardData> = {
    shouldShow: ({ href, link }) =>
      isOurScheme(href) && (!inEditableEditor(link) || held),
    fetchMetadata: async ({ href, editor }) => {
      const state = deps.resolve(href);
      if (!state) return null;
      if (state.state === "here") {
        return {
          state,
          details: { path: [], heading: hereHeading(editor, state.tocId) },
        };
      }
      const details = await deps.details(state);
      return {
        state,
        details: details ?? { path: [] },
        ...(state.state === "resolves" || state.state === "in_trash"
          ? { title: state.title }
          : {}),
      };
    },
    render,
  };

  return {
    options,
    modHeld: () => held,
    dispose() {
      win.removeEventListener("keydown", onKeyDown, true);
      win.removeEventListener("keyup", onKeyUp, true);
      win.removeEventListener("blur", onBlur);
      win.removeEventListener("pointermove", onPointerMove, true);
    },
  };
}
