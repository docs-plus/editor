"use client";

import {
  createContext,
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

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

/** The menu's trigger element, which its root reads the direction from. */
const TriggerContext = createContext<RefObject<Element | null> | null>(null);

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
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
 * it. Each menu therefore sets the direction it opens in from its trigger,
 * whether a press, a key or code opened it, and its submenus, chevrons and
 * arrow keys follow.
 */
function DropdownMenu({ onOpenChange, open, ...props }: MenuRoot.Props) {
  const [direction, setDirection] = useState<MenuDirection>("ltr");
  const trigger = useRef<Element | null>(null);
  // A controlled menu opened from code (or after a wait, as `useMenuGate`
  // does) reads its trigger when it opens; with none, the page.
  useLayoutEffect(() => {
    if (open) setDirection(menuDirectionOf(trigger.current));
  }, [open]);
  return (
    <TriggerContext.Provider value={trigger}>
      <DirectionProvider direction={direction}>
        <MenuRoot
          data-slot="dropdown-menu"
          open={open}
          onOpenChange={(next, details) => {
            if (next) {
              setDirection(
                menuDirectionOf(triggerOf(details) ?? trigger.current),
              );
            }
            onOpenChange?.(next, details);
          }}
          {...props}
        />
      </DirectionProvider>
    </TriggerContext.Provider>
  );
}

function DropdownMenuTrigger({ ref, ...props }: MenuTrigger.Props) {
  const trigger = useContext(TriggerContext);
  const setRef = useCallback(
    (element: HTMLElement | null) => {
      if (trigger) trigger.current = element;
      assignRef(ref, element);
    },
    [trigger, ref],
  );
  return (
    <MenuTrigger data-slot="dropdown-menu-trigger" ref={setRef} {...props} />
  );
}

export { DropdownMenu, DropdownMenuTrigger };
