"use client";

import { useLayoutEffect, useRef, useState } from "react";

// By file, not through `@base-ui/react/menu`: that entry is one `Menu`
// namespace barrel, and Turbopack puts every part the app uses through it
// (popup, positioner, items, submenus) in the first chunk that imports it.
// These are the same modules the barrel re-exports, so contexts match.
import { DirectionProvider } from "../../node_modules/@base-ui/react/direction-provider/DirectionProvider.mjs";
import { MenuRoot } from "../../node_modules/@base-ui/react/menu/root/MenuRoot.mjs";
import { MenuTrigger } from "../../node_modules/@base-ui/react/menu/trigger/MenuTrigger.mjs";

export type MenuDirection = "ltr" | "rtl";

/**
 * The direction a menu opens in: its trigger's, which follows the page's
 * `dir` and any `dir` block around the trigger. Without a trigger, the
 * page's.
 */
export function menuDirectionOf(
  trigger: Element | null | undefined,
): MenuDirection {
  const element = trigger ?? document.documentElement;
  return getComputedStyle(element).direction === "rtl" ? "rtl" : "ltr";
}

function triggerOf(details: MenuRoot.ChangeEventDetails): Element | null {
  if (details.trigger) return details.trigger;
  const target = details.event?.target;
  return target instanceof Element ? target : null;
}

/**
 * The parts of `dropdown-menu.tsx` a closed menu needs: the root and its
 * trigger. Eager code (the editor chunk) imports only these; the popup,
 * positioner and items stay in the lazy chunks that render them (owner
 * decision O1).
 *
 * Base UI reads the direction from its own provider, never from the page:
 * without one every menu is left to right, so in a right-to-left page a
 * submenu opened to the right (its `inline-end` in LTR) and ← did not open
 * it. Each menu therefore sets the direction it opens in, read from its
 * trigger as it opens (or, opened from code, from the page), and its
 * submenus, chevrons and arrow keys follow.
 */
function DropdownMenu({ onOpenChange, open, ...props }: MenuRoot.Props) {
  const [direction, setDirection] = useState<MenuDirection>("ltr");
  // Set when Base UI asks to open (a trigger press, hover or key).
  const asked = useRef(false);
  // Opened from code (`open` with no request): the page's direction.
  useLayoutEffect(() => {
    if (!open) asked.current = false;
    else if (!asked.current) setDirection(menuDirectionOf(null));
  }, [open]);
  return (
    <DirectionProvider direction={direction}>
      <MenuRoot
        data-slot="dropdown-menu"
        open={open}
        onOpenChange={(next, details) => {
          if (next) {
            asked.current = true;
            setDirection(menuDirectionOf(triggerOf(details)));
          }
          onOpenChange?.(next, details);
        }}
        {...props}
      />
    </DirectionProvider>
  );
}

function DropdownMenuTrigger({ ...props }: MenuTrigger.Props) {
  return <MenuTrigger data-slot="dropdown-menu-trigger" {...props} />;
}

export { DropdownMenu, DropdownMenuTrigger };
