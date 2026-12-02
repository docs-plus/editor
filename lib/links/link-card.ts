/**
 * The link card (search-linking §4.5a, approved 2026-11-22): one body for
 * the hover card (pointer) and the preview dialog (click, Mod-K). Plain
 * DOM, because the Hyperlink extension renders both frames outside React;
 * it lives in the host's lazy chunk with the rest of `lib/links`.
 *
 * - **Body:** the anchor's state icon, the current title (with
 *   "› Heading"), the meta line ([In Trash] · folder path · Edited date)
 *   and a 2-line snippet. The raw link and its key never appear.
 * - **Footer:** the same three controls on both shells: Open (Go to
 *   Section for `here#`), Copy Link and ⋯. ⋯ holds Open in New Tab and
 *   Restore | Use Current Title | Remove Link (L2), and exists only when
 *   it holds something.
 * - **⋯ is a menu button whose menu is a child of the card,** not a
 *   portalled `DropdownMenu`: extension 2.3.0 closes the hover card on a
 *   pointer press or hover outside its frame, so a portalled menu would
 *   close the card it belongs to (WCAG 1.4.13 "persistent"). The menu
 *   keeps `DropdownMenu`'s geometry and keys: Enter, Space and ↓ open on
 *   the first item, ↑ on the last; ↑ ↓ wrap, Home and End jump; Esc closes
 *   only the menu and focuses ⋯; Tab closes it and moves on.
 * - **Hover card buttons are out of the tab order** (`tabindex="-1"`) but
 *   in the accessibility tree; the dialog's are tabbable, and its initial
 *   focus is Open, or the card itself when there is no Open (never Remove
 *   Link). The extension's frame is the dialog (`role="dialog"`, "Link
 *   preview", `aria-modal` unset); the card inside it is a group labelled
 *   by its title.
 */
import { attachTooltip, hideTooltip } from "@docs.plus/extension-hyperlink";

import { CARD_ICONS, type CardIconName } from "@/lib/links/card-icons";
import { LINK_COPY, presentationOf } from "@/lib/links/link-copy";
import { buildIconSvg, svgFor } from "@/lib/links/link-icon";
import type { LinkState } from "@/lib/links/resolve";

/** What the index adds to a resolved link, beyond its `LinkState`. */
export interface LinkDetails {
  /** Folder names from the Library root down; empty at the root. */
  readonly path: readonly string[];
  /** The last content change (`docs.modified_at`). */
  readonly modifiedAt?: number;
  /** The document's opening lines (`docs.snippet`). */
  readonly snippet?: string;
  /** The heading a heading link or `here#` link points at, when known. */
  readonly heading?: string | null;
}

export interface LinkCardModel {
  readonly state: LinkState;
  /** The link's own text: the loading title, and Use Current Title's test. */
  readonly linkText: string;
  /** Null while the details load (the loading state, `aria-busy`). */
  readonly details: LinkDetails | null;
}

export interface LinkCardHandlers {
  /** Follows the link; `newTab` only from Open in New Tab. */
  open(newTab: boolean): void;
  copy(): void;
  /** In Trash, editable: brings the target back. */
  restore?(): void;
  /**
   * Editable: Turn into Chip (a text link) or Turn into Link (a chip),
   * §4.2a; ⋯'s edits group, before Use Current Title.
   */
  turnInto?: { readonly label: string; run(): void };
  /** Editable: replaces the link's text with `title`, one undo step. */
  useCurrentTitle?(title: string): void;
  /** Editable: removes the link, keeping its text. */
  removeLink?(): void;
  /** Esc on the card (no menu open). */
  dismiss?(): void;
}

export interface LinkCardOptions {
  readonly mode: "hover" | "dialog";
  readonly editable: boolean;
  /** Today, for the date's year rule (tests pass one). */
  readonly now?: number;
}

export interface LinkCard {
  readonly element: HTMLElement;
  /** Redraws the body (the footer and focus stay) with new details. */
  update(model: LinkCardModel): void;
  destroy(): void;
}

/** Icons that mirror in a right-to-left card (§4.5a Right to left). */
const DIRECTIONAL: ReadonlySet<CardIconName> = new Set([
  "arrow-up-right",
  "square-arrow-up-right-exit",
]);

/** True for an icon that mirrors in a right-to-left surface. */
export function isDirectionalIcon(name: CardIconName): boolean {
  return DIRECTIONAL.has(name);
}

const SEPARATOR = "›"; // ›, Bidi_Mirrored: never swapped in code

let ids = 0;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name: CardIconName): SVGSVGElement {
  const svg = buildIconSvg(CARD_ICONS[name]);
  svg.setAttribute("aria-hidden", "true");
  return svg;
}

/**
 * The folder path as the card shows it (§4.5a Content rules): no Library
 * root; one or two folders whole; deeper paths keep the first and the last.
 */
export function cardPath(path: readonly string[]): string {
  if (path.length <= 2) return path.join(` ${SEPARATOR} `);
  return [path[0], "…", path[path.length - 1]].join(` ${SEPARATOR} `);
}

const DAY_MONTH = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});
const DAY_MONTH_YEAR = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** "Edited 12 Nov"; the year only when it isn't this one. */
export function editedLabel(at: number, now = Date.now()): string {
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return `Edited ${(sameYear ? DAY_MONTH : DAY_MONTH_YEAR).format(date)}`;
}

/** The text Use Current Title would write; null when it isn't offered. */
export function currentTitleFor(model: LinkCardModel): string | null {
  const { state, details } = model;
  if (!details) return null; // hidden while loading
  let target: string | null | undefined = null;
  if (state.state === "here") target = details.heading;
  else if (state.state === "resolves" || state.state === "in_trash") {
    target = state.tocId ? details.heading : state.title;
  }
  const title = target?.trim();
  if (!title || title === model.linkText.trim()) return null;
  return title;
}

/** One action: a ⋯ menu item, or a row of the phone sheet. */
export interface LinkCardAction {
  readonly label: string;
  readonly icon: CardIconName;
  readonly run: () => void;
}

type MenuItem = LinkCardAction;

/** ⋯'s groups in order, empty groups dropped (§4.5a States and actions). */
function menuGroups(
  model: LinkCardModel,
  handlers: LinkCardHandlers,
  editable: boolean,
): MenuItem[][] {
  const { state } = model;
  const opens = state.state === "resolves" || state.state === "in_trash";
  const ways: MenuItem[] = [];
  if (opens) {
    ways.push({
      label: "Open in New Tab",
      icon: "square-arrow-up-right-exit",
      run: () => handlers.open(true),
    });
  }
  if (!editable) return ways.length ? [ways] : [];
  const restore = handlers.restore;
  if (state.state === "in_trash" && restore) {
    ways.push({ label: "Restore", icon: "undo-2", run: () => restore() });
  }
  const edits: MenuItem[] = [];
  const turnInto = handlers.turnInto;
  if (turnInto) {
    edits.push({
      label: turnInto.label,
      icon: "arrow-right-left",
      run: () => turnInto.run(),
    });
  }
  const title = currentTitleFor(model);
  const replaceTitle = handlers.useCurrentTitle;
  if (title && replaceTitle) {
    edits.push({
      label: "Use Current Title",
      icon: "refresh-cw",
      run: () => replaceTitle(title),
    });
  }
  const remove = handlers.removeLink;
  const removes: MenuItem[] =
    remove && state.state !== "unknown_form"
      ? [{ label: "Remove Link", icon: "unlink", run: () => remove() }]
      : [];
  return [ways, edits, removes].filter((group) => group.length > 0);
}

/**
 * The phone sheet's rows (§4.5a Phone): every action, no ⋯. The first
 * group starts with Open (Go to Section on `here#`) and Copy Link, then
 * ⋯'s ways to open; the edits and Remove Link follow in their own groups.
 */
export function sheetGroups(
  model: LinkCardModel,
  handlers: LinkCardHandlers,
  editable: boolean,
): LinkCardAction[][] {
  const { state } = model;
  const opens = state.state === "resolves" || state.state === "in_trash";
  const first: LinkCardAction[] = [];
  if (opens || state.state === "here") {
    first.push(
      {
        label: opens ? "Open" : "Go to Section",
        icon: "arrow-up-right",
        run: () => handlers.open(false),
      },
      { label: "Copy Link", icon: "copy", run: () => handlers.copy() },
    );
  }
  const groups = menuGroups(model, handlers, editable);
  // ⋯'s first group is the ways to open when the link opens.
  if (
    first.length > 0 &&
    opens &&
    groups[0]?.[0]?.label === "Open in New Tab"
  ) {
    const [ways, ...rest] = groups;
    return [[...first, ...(ways ?? [])], ...rest];
  }
  return [first, ...groups].filter((group) => group.length > 0);
}

/** Title (and "› Heading") in one isolate, so the title gives way first. */
function titleRun(title: string, heading: string | null): HTMLElement {
  const run = document.createElement("bdi");
  run.dir = "auto";
  run.className = "doc-link-card-run";
  run.append(element("span", "doc-link-card-t", title));
  if (heading) {
    const sep = element("span", "doc-link-card-sep", SEPARATOR);
    sep.setAttribute("aria-hidden", "true");
    // Read as "Q4 budget, Travel": the glyph is hidden.
    const pause = element("span", "doc-link-card-sr", ", ");
    run.append(sep, pause, element("span", "doc-link-card-h", heading));
  }
  return run;
}

function dot(): HTMLElement {
  const node = element("span", "doc-link-card-dot", "·");
  node.setAttribute("aria-hidden", "true");
  return node;
}

function metaLine(parts: (HTMLElement | null)[]): HTMLElement | null {
  const shown = parts.filter((part): part is HTMLElement => part !== null);
  if (shown.length === 0) return null;
  const meta = element("p", "doc-link-card-meta");
  shown.forEach((part, index) => {
    if (index > 0) meta.append(dot());
    meta.append(part);
  });
  return meta;
}

/** The body for one state: title row, meta, snippet. */
export function renderLinkCardBody(
  model: LinkCardModel,
  titleId: string,
  now: number,
): HTMLElement {
  const { state, details } = model;
  const presentation = presentationOf(state.state);
  const body = element("div", "doc-link-card-body");
  const head = element("div", "doc-link-card-head");
  const mark = element("span", "doc-link-card-icon");
  mark.setAttribute("aria-hidden", "true");
  mark.append(svgFor(presentation));
  const text = element("div", "doc-link-card-htext");
  head.append(mark, text);
  body.append(head);

  const message = (main: string, sub?: string) => {
    const msg = element("p", "doc-link-card-msg", main);
    msg.id = titleId;
    text.append(msg);
    if (sub) text.append(element("p", "doc-link-card-sub", sub));
  };

  switch (state.state) {
    case "deleted":
    case "not_in_library": {
      const [main, ...rest] = LINK_COPY.notAvailable.split(". ");
      message(`${main}.`, rest.join(". "));
      return body;
    }
    case "invalid":
      message(LINK_COPY.invalid);
      return body;
    case "unknown_form":
      message(LINK_COPY.unknownForm);
      return body;
    case "here": {
      const title = element("p", "doc-link-card-title");
      title.id = titleId;
      title.append(
        titleRun(details?.heading?.trim() || model.linkText.trim(), null),
      );
      text.append(title);
      const meta = element("p", "doc-link-card-meta", "In this document");
      text.append(meta);
      return body;
    }
    case "resolves":
    case "in_trash": {
      const title = element("p", "doc-link-card-title");
      title.id = titleId;
      if (!details) {
        // Loading (cold start): the stored label, a static bar.
        title.append(titleRun(model.linkText.trim() || state.title, null));
        title.classList.add("is-clamped");
        text.append(title);
        const bar = element("span", "doc-link-card-skeleton");
        bar.setAttribute("aria-hidden", "true");
        text.append(
          bar,
          element("span", "doc-link-card-sr", "Loading details"),
        );
        return body;
      }
      const heading = state.tocId ? (details.heading?.trim() ?? null) : null;
      title.append(titleRun(state.title, heading || null));
      if (!heading) title.classList.add("is-clamped");
      text.append(title);
      const path = cardPath(details.path);
      let pathNode: HTMLElement | null = null;
      if (path) {
        pathNode = document.createElement("bdi");
        pathNode.dir = "auto";
        pathNode.className = "doc-link-card-path";
        pathNode.textContent = path;
      }
      const meta = metaLine([
        state.state === "in_trash"
          ? element("span", "doc-link-card-state", "In Trash")
          : null,
        pathNode,
        details.modifiedAt
          ? element(
              "span",
              "doc-link-card-date",
              editedLabel(details.modifiedAt, now),
            )
          : null,
      ]);
      if (meta) text.append(meta);
      const snippet = details.snippet?.trim();
      if (snippet) {
        const snip = element("p", "doc-link-card-snippet", snippet);
        snip.dir = "auto";
        body.append(snip);
      }
      return body;
    }
  }
}

function footerButton(
  action: "open" | "copy" | "more",
  className: string,
  iconName: CardIconName,
  label: string,
  tabbable: boolean,
  withText: boolean,
): HTMLButtonElement {
  const button = element("button", `doc-link-card-btn ${className}`);
  button.type = "button";
  // What focus restore looks a rebuilt control up by.
  button.dataset.action = action;
  if (!tabbable) button.tabIndex = -1;
  button.append(icon(iconName));
  if (withText) button.append(element("span", "", label));
  else button.setAttribute("aria-label", label);
  return button;
}

/** The ⋯ menu inside the card, with `DropdownMenu`'s keys. */
function createMenu(
  card: HTMLElement,
  more: HTMLButtonElement,
  groups: MenuItem[][],
) {
  const menu = element("div", "doc-link-card-menu");
  menu.id = `doc-link-card-menu-${++ids}`;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "More link actions");
  menu.tabIndex = -1;
  menu.hidden = true;
  const items: HTMLElement[] = [];
  groups.forEach((group, index) => {
    if (index > 0) {
      const sep = element("div", "doc-link-card-sep-line");
      sep.setAttribute("role", "separator");
      menu.append(sep);
    }
    for (const entry of group) {
      const item = element("div", "doc-link-card-item");
      item.setAttribute("role", "menuitem");
      item.tabIndex = -1;
      item.append(icon(entry.icon), element("span", "", entry.label));
      if (DIRECTIONAL.has(entry.icon)) item.classList.add("is-directional");
      item.addEventListener("click", () => {
        close(false);
        entry.run();
      });
      items.push(item);
      menu.append(item);
    }
  });

  const isOpen = () => !menu.hidden;
  const focusItem = (index: number) => {
    const n = items.length;
    items[((index % n) + n) % n]?.focus({ preventScroll: true });
  };
  const open = (start: "first" | "last" | "none") => {
    hideTooltip();
    menu.hidden = false;
    more.setAttribute("aria-expanded", "true");
    more.setAttribute("aria-controls", menu.id);
    // Flip above ⋯ when the menu would leave the viewport.
    menu.dataset.side = "bottom";
    const rect = menu.getBoundingClientRect();
    if (rect.bottom > window.innerHeight && rect.height > 0) {
      menu.dataset.side = "top";
    }
    if (start === "first") focusItem(0);
    else if (start === "last") focusItem(items.length - 1);
    else menu.focus({ preventScroll: true });
  };
  function close(refocus: boolean) {
    if (!isOpen()) return;
    menu.hidden = true;
    more.setAttribute("aria-expanded", "false");
    more.removeAttribute("aria-controls");
    if (refocus) more.focus({ preventScroll: true });
  }

  more.addEventListener("click", (event) => {
    if (isOpen()) close(true);
    // A pointer click opens without highlighting an item; a keyboard
    // click (Enter, Space: detail 0) opens on the first.
    else open(event.detail === 0 ? "first" : "none");
  });
  more.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      open(event.key === "ArrowDown" ? "first" : "last");
    }
  });
  menu.addEventListener("keydown", (event) => {
    const at = items.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusItem(at + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusItem(at < 0 ? items.length - 1 : at - 1);
        break;
      case "Home":
        event.preventDefault();
        focusItem(0);
        break;
      case "End":
        event.preventDefault();
        focusItem(items.length - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        if (at >= 0) items[at]?.click();
        break;
      case "Escape":
        // One layer at a time: the menu, not the card.
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case "Tab": {
        // Never traps: close and move on from ⋯ (Shift+Tab: back).
        event.preventDefault();
        event.stopPropagation();
        close(false);
        const order = [
          ...card.querySelectorAll<HTMLElement>(".doc-link-card-btn"),
        ].filter((button) => button.tabIndex >= 0);
        const from = order.indexOf(more);
        const next =
          order.length > 0
            ? order[
                (from + (event.shiftKey ? -1 : 1) + order.length) % order.length
              ]
            : more;
        (next ?? more).focus({ preventScroll: true });
        break;
      }
    }
  });
  // A press elsewhere in the card closes the menu.
  const onPointerDown = (event: PointerEvent) => {
    if (!isOpen()) return;
    const target = event.target as Node | null;
    if (target && (menu.contains(target) || more.contains(target))) return;
    close(false);
  };
  card.addEventListener("pointerdown", onPointerDown);
  return {
    menu,
    isOpen,
    close,
    /** Removes the card listener (a rebuilt footer makes a new menu). */
    dispose: () => card.removeEventListener("pointerdown", onPointerDown),
  };
}

/** A key that edits text where it lands: Enter, deletion or a character. */
const editsText = (event: KeyboardEvent): boolean =>
  event.key === "Enter" ||
  event.key === "Backspace" ||
  event.key === "Delete" ||
  (event.key.length === 1 && !event.ctrlKey && !event.metaKey);

/**
 * Builds the card. `handlers` decide what can run; the model decides what
 * shows (§4.5a States and actions).
 */
export function createLinkCard(
  initial: LinkCardModel,
  handlers: LinkCardHandlers,
  options: LinkCardOptions,
): LinkCard {
  const dialog = options.mode === "dialog";
  const now = options.now ?? Date.now();
  const titleId = `doc-link-card-title-${++ids}`;
  const card = element("div", "doc-link-card");
  card.dataset.mode = options.mode;
  // A group named by its title in both shells: the extension's frame is
  // already the dialog ("Link preview") or the hover frame, and a second
  // dialog inside it would be announced twice.
  card.setAttribute("role", "group");
  card.setAttribute("aria-labelledby", titleId);
  if (dialog) card.tabIndex = -1;
  const detach: (() => void)[] = [];
  let model = initial;
  let body = renderLinkCardBody(model, titleId, now);
  const setState = () => {
    card.dataset.linkState = presentationOf(model.state.state);
    if (model.details) card.removeAttribute("aria-busy");
    else card.setAttribute("aria-busy", "true");
  };
  setState();
  card.append(body);

  // The footer is built once from the first model, so focus survives an
  // update; the loading state's footer already matches the loaded one,
  // except Use Current Title, which `update` adds to ⋯ by rebuilding it.
  const footer = element("div", "doc-link-card-foot");
  const row = element("div", "doc-link-card-row");
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "Link actions");
  footer.append(row);
  let menuApi: ReturnType<typeof createMenu> | null = null;

  const tooltips: (() => void)[] = [];
  const dropFooter = () => {
    for (const off of tooltips.splice(0)) off();
    menuApi?.dispose();
    menuApi?.menu.remove();
    menuApi = null;
  };
  detach.push(dropFooter);
  const buildFooter = () => {
    dropFooter();
    row.replaceChildren();
    const state = model.state.state;
    const opens = state === "resolves" || state === "in_trash";
    const tabbable = dialog;
    if (opens || state === "here") {
      const primary = footerButton(
        "open",
        "is-primary",
        "arrow-up-right",
        opens ? "Open" : "Go to Section",
        tabbable,
        true,
      );
      primary.addEventListener("click", () => handlers.open(false));
      if (dialog) primary.dataset.popoverAutofocus = "";
      row.append(primary);
      const copy = footerButton(
        "copy",
        "is-icon is-copy",
        "copy",
        "Copy Link",
        tabbable,
        false,
      );
      copy.addEventListener("click", () => handlers.copy());
      tooltips.push(attachTooltip(copy, "Copy Link"));
      row.append(copy);
    }
    const groups = menuGroups(model, handlers, options.editable);
    if (groups.length > 0) {
      const more = footerButton(
        "more",
        "is-icon is-more",
        "ellipsis",
        "More link actions",
        tabbable,
        false,
      );
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", "false");
      tooltips.push(attachTooltip(more, "More link actions"));
      row.append(more);
      menuApi = createMenu(card, more, groups);
      card.append(menuApi.menu);
    }
    footer.hidden = row.childElementCount === 0;
    // No Open: the dialog itself takes focus (Not available), never ⋯.
    if (dialog && !row.querySelector("[data-popover-autofocus]")) {
      card.dataset.popoverAutofocus = "";
    } else {
      delete card.dataset.popoverAutofocus;
    }
  };
  card.append(footer);
  buildFooter();

  // Esc peels one layer at a time (§4.5a): a showing tooltip, then the
  // menu (its own handler, which runs first and stops the key), then the
  // card.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target === card && editsText(event)) {
      // The card itself has no action for the key, and WebKit would apply
      // it to the editor, where the selection still is (Enter split the
      // paragraph under a Not available card, §4.5a).
      event.preventDefault();
      return;
    }
    if (event.key !== "Escape") return;
    if (document.querySelector(".floating-tooltip.visible")) {
      hideTooltip();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!menuApi?.isOpen()) handlers.dismiss?.();
  };
  card.addEventListener("keydown", onKeyDown);
  detach.push(() => card.removeEventListener("keydown", onKeyDown));

  return {
    element: card,
    update(next) {
      const hadTitle = currentTitleFor(model) !== null;
      model = next;
      const fresh = renderLinkCardBody(model, titleId, now);
      body.replaceWith(fresh);
      body = fresh;
      setState();
      // ⋯'s contents can change (Use Current Title appears once the
      // details arrive); rebuild it only then, and not while it is open.
      if (currentTitleFor(model) !== null && !hadTitle && !menuApi?.isOpen()) {
        const focused =
          document.activeElement instanceof HTMLElement &&
          row.contains(document.activeElement)
            ? document.activeElement.dataset.action
            : undefined;
        buildFooter();
        if (focused) {
          row
            .querySelector<HTMLElement>(`[data-action="${focused}"]`)
            ?.focus({ preventScroll: true });
        }
      }
    },
    destroy() {
      for (const off of detach.splice(0)) off();
      hideTooltip();
    },
  };
}
