"use client";

import { forwardRef, useEffect, useRef } from "react";

import { useComposedRef } from "@/hooks/use-composed-ref";
import { t } from "@/lib/i18n/t-core";
import { cn } from "@/lib/utils";

type BaseProps = React.HTMLAttributes<HTMLDivElement>;

interface ToolbarProps extends BaseProps {
  /**
   * `fixed`: the sticky row. `floating`: the bubble. `docked`: the phone
   * bar, fixed to the bottom of the viewport (spec §4.7; the caller lifts it
   * above the keyboard).
   */
  variant?: "floating" | "fixed" | "docked";
  /**
   * Esc on a toolbar item (not inside an open menu, which handles its own
   * Esc in a portal). The editor shell returns focus to the document with
   * its selection, in one press even while the item shows its tooltip.
   */
  onEscape?: () => void;
}

/**
 * Roving items. `data-toolbar-item` is stamped on every collected item, so
 * a non-button opted in by `[tabindex="0"]` stays an item after the toolbar
 * sets it to `-1`.
 */
const ITEM_SELECTOR =
  'button, [role="button"], [tabindex="0"], [data-toolbar-item]';
const ROVING_GROUP_SELECTOR = "[data-roving-group]";
/**
 * Base UI's focus guards: `tabindex="0"` spans it renders around an open
 * popup's trigger and portal, which route Tab into and out of the popup.
 * Never roving items: an arrow onto one would close the popup and throw
 * focus out of the toolbar, and their `tabindex` is Base UI's to own.
 */
const FOCUS_GUARD_SELECTOR = "[data-base-ui-focus-guard]";
const SKIP_SELECTOR = `[data-roving-skip], [hidden], ${FOCUS_GUARD_SELECTOR}`;
const MOVES: Record<string, (current: number, last: number) => number> = {
  ArrowRight: (current) => current + 1,
  ArrowLeft: (current) => current - 1,
  Home: () => 0,
  End: (_current, last) => last,
};

function isVisible(el: HTMLElement): boolean {
  if (el.closest(SKIP_SELECTOR)) return false;
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : true;
}

/** The toolbar's roving items in DOM order, collected now (never cached). */
export function collectToolbarItems(toolbar: HTMLElement): HTMLElement[] {
  return Array.from(
    toolbar.querySelectorAll<HTMLElement>(ITEM_SELECTOR),
  ).filter((el) => !el.closest(ROVING_GROUP_SELECTOR) && isVisible(el));
}

function setTabIndex(el: HTMLElement, value: "0" | "-1") {
  if (el.getAttribute("tabindex") !== value) el.setAttribute("tabindex", value);
  if (!el.hasAttribute("data-toolbar-item")) {
    el.setAttribute("data-toolbar-item", "");
  }
}

/**
 * Focuses the toolbar's tab stop, or its first item. Returns whether
 * something in the toolbar took focus (Alt+F10).
 */
export function focusRovingItem(toolbar: HTMLElement | null): boolean {
  if (!toolbar) return false;
  const items = collectToolbarItems(toolbar);
  const stop =
    items.find((el) => el.getAttribute("tabindex") === "0") ?? items[0];
  stop?.focus();
  return Boolean(stop && toolbar.contains(document.activeElement));
}

/**
 * The item that takes over from `el` once the ladder or the simplified
 * toolbar hid it: its group's stand-in (spec §4.6), else the item now at
 * its old index.
 */
function replacementFor(
  el: HTMLElement | null,
  index: number,
  items: HTMLElement[],
): HTMLElement | undefined {
  const tier = el?.closest<HTMLElement>("[data-collapse-tier]");
  const group = tier?.parentElement?.querySelector(
    `[data-collapse-standin="${tier.dataset.collapseTier}"]`,
  );
  // Matched against the collected items: a stand-in that was hidden until
  // now is not stamped `data-toolbar-item` yet.
  const standIn = group && items.find((item) => group.contains(item));
  return standIn || items[Math.min(index, items.length - 1)];
}

/**
 * One Tab stop with a DOM-owned roving tabindex (WAI-ARIA toolbar): the
 * toolbar writes `tabindex` on every item (one `0`, the rest `-1`), the
 * stop follows focus, and arrow keys move from the focused item, computed
 * at keydown (never a stale index). A removed focused item passes focus to
 * its neighbour at the same index.
 */
function useRovingTabindex(toolbarRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    let stop: HTMLElement | null = null;
    let stopIndex = 0;
    let lastFocus: { el: HTMLElement; index: number } | null = null;

    const normalize = () => {
      const items = collectToolbarItems(toolbar);
      if (items.length === 0) return items;
      if (!stop || !items.includes(stop)) {
        stop = replacementFor(stop, stopIndex, items) ?? items[0];
      }
      stopIndex = items.indexOf(stop);
      for (const el of items) setTabIndex(el, el === stop ? "0" : "-1");
      return items;
    };

    const repairFocus = (items: HTMLElement[]) => {
      const last = lastFocus;
      if (!last || last.el.isConnected || items.length === 0) return;
      lastFocus = null;
      const active = document.activeElement;
      const focusLost =
        !active ||
        active === document.body ||
        !active.isConnected ||
        active === last.el;
      if (focusLost) items[Math.min(last.index, items.length - 1)]?.focus();
    };

    /** Marks items mounted while focus is elsewhere: no layout reads. */
    const stampInactive = (el: Element) => {
      if (!(el instanceof HTMLElement) || el === stop) return;
      if (el.matches(FOCUS_GUARD_SELECTOR)) return;
      if (el.closest(ROVING_GROUP_SELECTOR)) return;
      setTabIndex(el, "-1");
    };

    const needsFullPass = (records: MutationRecord[]): boolean => {
      if (lastFocus || !stop || !stop.isConnected) return true;
      if (toolbar.contains(document.activeElement)) return true;
      const current = stop;
      return records.some(
        (record) =>
          record.type === "attributes" &&
          record.attributeName !== "tabindex" &&
          record.target.contains(current),
      );
    };

    /**
     * Full pass (visibility reads) only while focus is in the toolbar, the
     * focused item just went away, or the stop changed. Otherwise the
     * context slot swapping its buttons on an arrow key in the editor only
     * stamps the new items `-1`, so the toolbar stays one Tab stop.
     */
    const onMutation = (records: MutationRecord[]) => {
      if (needsFullPass(records)) {
        repairFocus(normalize());
        return;
      }
      const stampTree = (node: Node) => {
        if (!(node instanceof Element)) return;
        if (node.matches(ITEM_SELECTOR)) stampInactive(node);
        for (const el of node.querySelectorAll(ITEM_SELECTOR)) {
          stampInactive(el);
        }
      };
      for (const record of records) {
        if (record.type === "childList") {
          record.addedNodes.forEach(stampTree);
        } else if (record.attributeName !== "tabindex") {
          // Un-hidden or re-enabled items were never stamped by a full pass.
          stampTree(record.target);
        } else if (
          record.target !== stop &&
          record.target instanceof Element &&
          record.target.getAttribute("tabindex") === "0"
        ) {
          stampInactive(record.target);
        }
      }
    };

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      if (toolbar.contains(target)) {
        target.setAttribute("data-focus-visible", "true");
      }
      const item = rovingItemOf(target);
      if (!item || !toolbar.contains(item)) return;
      const items = collectToolbarItems(toolbar);
      const index = items.indexOf(item);
      if (index < 0) return;
      stop = item;
      stopIndex = index;
      lastFocus = { el: item, index };
      for (const el of items) setTabIndex(el, el === item ? "0" : "-1");
    };

    const onFocusOut = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      target.removeAttribute?.("data-focus-visible");
      const next = event.relatedTarget;
      // Blurring to nothing while still shown is a real blur; an item a
      // tier hid or a render removed keeps `lastFocus` for the repair.
      if (
        next instanceof Node
          ? !toolbar.contains(next)
          : target.checkVisibility?.()
      ) {
        lastFocus = null;
      }
    };

    /**
     * The responsive ladder hides and shows items with container queries,
     * which no MutationObserver sees: on a width change, re-collect so a
     * revealed stand-in is stamped `-1` and a hidden stop (or focused item)
     * hands over to a visible one (spec §4.6, focus repair only).
     */
    let resizeFrame = 0;
    let lastWidth = toolbar.clientWidth;
    const resizeObserver = new ResizeObserver(() => {
      if (toolbar.clientWidth === lastWidth) return;
      lastWidth = toolbar.clientWidth;
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        const items = normalize();
        const last = lastFocus;
        const active = document.activeElement;
        // Chromium blurs an item a tier hides (display: none), so focus is
        // usually on <body> by now: hand it to that group's stand-in.
        if (
          !last ||
          items.includes(last.el) ||
          (active && active !== document.body && active !== last.el)
        ) {
          return;
        }
        replacementFor(last.el, last.index, items)?.focus();
      });
    });

    normalize();
    resizeObserver.observe(toolbar);
    const observer = new MutationObserver(onMutation);
    observer.observe(toolbar, {
      childList: true,
      subtree: true,
      attributes: true,
      // The simplified toolbar's density shows and hides groups by CSS.
      attributeFilter: [
        "tabindex",
        "hidden",
        "disabled",
        "data-toolbar-density",
      ],
    });
    toolbar.addEventListener("focusin", onFocusIn);
    toolbar.addEventListener("focusout", onFocusOut);
    return () => {
      observer.disconnect();
      resizeObserver.disconnect();
      cancelAnimationFrame(resizeFrame);
      toolbar.removeEventListener("focusin", onFocusIn);
      toolbar.removeEventListener("focusout", onFocusOut);
    };
  }, [toolbarRef]);
}

function rovingItemOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  if (target.closest(ROVING_GROUP_SELECTOR)) return null;
  return target.closest<HTMLElement>("[data-toolbar-item]");
}

/**
 * Arrow/Home/End on a toolbar item. Runs as React `onKeyDown` on the
 * toolbar, so it bubbles after the items' own React handlers: an item that
 * handles a key (prevents its default or stops it) keeps it. Events
 * bubbling through React portals (open menus) are ignored.
 */
function handleRovingKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
  const toolbar = event.currentTarget;
  if (!toolbar.contains(event.target as Node)) return;
  const item = rovingItemOf(event.target);
  if (!item) return;
  // Base UI prevents the default of every key but Tab on a focusable
  // disabled button (to block activation); that must not trap the arrows.
  if (event.defaultPrevented && item.getAttribute("aria-disabled") !== "true") {
    return;
  }
  const move = MOVES[event.key];
  if (!move || event.altKey || event.ctrlKey || event.metaKey) return;
  const items = collectToolbarItems(toolbar);
  if (items.length === 0) return;
  const current = items.indexOf(item);
  const next = move(Math.max(current, 0), items.length - 1);
  event.preventDefault();
  items[(next + items.length) % items.length].focus();
}

/**
 * Esc on a toolbar item, in the capture phase: before the item's focus
 * tooltip takes it, so one press returns to the editor (the tooltip still
 * sees the key and closes; a hover tooltip with focus elsewhere keeps its
 * own Esc, WCAG 1.4.13). An item whose popup is open keeps the key, and
 * events from portals (open menus) never reach here.
 */
function handleEscapeCapture(
  event: React.KeyboardEvent<HTMLDivElement>,
  onEscape: (() => void) | undefined,
) {
  const item = rovingItemOf(event.target);
  if (
    event.key !== "Escape" ||
    !onEscape ||
    !item ||
    !event.currentTarget.contains(item) ||
    item.getAttribute("aria-expanded") === "true"
  ) {
    return;
  }
  event.preventDefault();
  onEscape();
}

const Toolbar = forwardRef<HTMLDivElement, ToolbarProps>(
  (
    { children, className, variant = "fixed", onEscape, onKeyDown, ...props },
    ref,
  ) => {
    const toolbarRef = useRef<HTMLDivElement>(null);
    const composedRef = useComposedRef(toolbarRef, ref);
    useRovingTabindex(toolbarRef);

    return (
      <div
        ref={composedRef}
        role="toolbar"
        aria-label={t("core.group.marks", "Formatting")}
        data-slot="toolbar"
        data-variant={variant}
        className={cn(
          "flex items-center gap-1",
          variant === "fixed" &&
            "sticky top-0 z-10 w-full min-h-11 bg-background border-b border-border px-2 overflow-x-auto overscroll-x-contain",
          // overflow-visible: a clipped container would cut the 2px focus
          // outline of the first and last items.
          variant === "floating" &&
            "p-0.5 rounded-lg border border-border bg-background shadow-md outline-none overflow-visible",
          // A constant 44px; cells share the width (spec §4.7, §6.7).
          variant === "docked" &&
            "fixed inset-x-0 bottom-0 z-40 h-11 justify-between gap-0 border-t border-border bg-background px-1 [container:mobile-bar/inline-size]",
          className,
        )}
        {...props}
        onKeyDownCapture={(event) => handleEscapeCapture(event, onEscape)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          handleRovingKeyDown(event);
        }}
      >
        {children}
      </div>
    );
  },
);
Toolbar.displayName = "Toolbar";

const ToolbarGroup = forwardRef<HTMLDivElement, BaseProps>(
  ({ children, className, ...props }, ref) => (
    <div
      ref={ref}
      role="group"
      data-slot="toolbar-group"
      className={cn("flex items-center gap-0.5 empty:hidden", className)}
      {...props}
    >
      {children}
    </div>
  ),
);
ToolbarGroup.displayName = "ToolbarGroup";

const ToolbarSeparator = forwardRef<HTMLDivElement, BaseProps>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      aria-hidden="true"
      data-slot="toolbar-separator"
      className={cn("mx-1 h-5 w-px self-center bg-foreground/20", className)}
      {...props}
    />
  ),
);
ToolbarSeparator.displayName = "ToolbarSeparator";

export { Toolbar, ToolbarGroup, ToolbarSeparator };
