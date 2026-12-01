"use client";

import {
  Component,
  type ComponentType,
  lazy,
  type ReactNode,
  Suspense,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import { loadV11Engine } from "@/lib/editor-actions/v11-actions";
import { lazyWithMessages } from "@/lib/i18n/lazy-messages";
import { t } from "@/lib/i18n/t-core";
import { CircleAlertIcon } from "@/lib/icons";
import { stylesApplied } from "@/lib/styles-applied";

import { prefetchMenuBodies } from "./lazy-menu";

/**
 * Surfaces that list registry actions show their labels (`actions`) and
 * why one is off (`reasons`) beside their own `menus` text.
 */
const ACTION_MENUS = ["menus", "actions", "reasons"];

let colorPanelModule: typeof import("./color/color-panel") | undefined;

/**
 * Surface chunks that are not on screen at first paint (owner decision
 * O1): the colour popover body and the Insert steps.
 */
export const loadColorPanel = lazyWithMessages("colour", () =>
  import("./color/color-panel").then((module) => (colorPanelModule = module)),
);
/**
 * The colour chunk once loaded, for code that must run synchronously (the
 * popover's offset functions); hovering or focusing a trigger loads it.
 */
export const loadedColorPanel = () => colorPanelModule;
export const loadInsertStep = lazyWithMessages(
  "insert",
  () => import("./insert/insert-step"),
);
/**
 * The identity dialog (`user-identity-button.tsx`), needed only after "Edit
 * identity" is clicked.
 */
export const loadIdentityDialog = lazyWithMessages("menus", () =>
  import("@/components/tiptap-ui/user-identity-dialog").then(
    (module) => module.UserIdentityDialog,
  ),
);

/**
 * The desktop selection bubble, which carries the desktop status pill
 * (`selection-bubble.tsx`). Phones never fetch it: below `DESKTOP_QUERY`
 * the phone bar carries its own pill.
 */
export const loadSelectionBubble = lazyWithMessages(
  ACTION_MENUS,
  () => import("./bubble/selection-bubble-view"),
);
export const DESKTOP_QUERY = "(min-width: 768px)";

/**
 * The announcer, as `announceLater()` imports it to say that a chunk did
 * not load: without it a failure offline is silent.
 */
const loadAnnouncer = () => import("@/lib/announce");

/**
 * Fetches both chunks and the menu chunk (`lazy-menu.tsx`) on hover or
 * focus of their triggers. When the browser is idle after the first
 * server sync it also fetches the formatting engine, the announcer, the
 * identity dialog and,
 * on desktop, the bubble with its pill, so the service worker has all of
 * them before the user goes offline, and a load failure on a cold offline
 * start is still said. A failed fetch is retried on open.
 */
export const preloadSurfaces = () => {
  const loads: (() => Promise<unknown>)[] = [
    loadColorPanel,
    loadInsertStep,
    loadV11Engine,
    loadAnnouncer,
    loadIdentityDialog,
  ];
  if (window.matchMedia?.(DESKTOP_QUERY).matches) {
    loads.push(loadSelectionBubble);
  }
  for (const load of loads) load().catch(() => undefined);
  prefetchMenuBodies();
};

interface SurfaceBoundaryProps {
  /** Shown while the chunk loads, and in place of a nameless failure. */
  fallback?: ReactNode;
  /** Called once the failure is caught, e.g. to let the next mount retry. */
  onError: () => void;
  /**
   * Names the surface in the failure hint ("colours" → "Couldn’t load
   * colours."). Without one a failure shows `fallback`, or nothing: the
   * bubble just stays away.
   */
  name?: string;
  /** Retry: re-render the owner, so it renders a fresh `lazy()`. */
  onRetry?: () => void;
  children?: ReactNode;
}

/**
 * Suspense for a lazy surface that never throws when the chunk does not
 * load (or the surface throws), so the editor and the rest of the page stay
 * mounted. A named surface says so in its place, with Retry (design pass
 * §12): muted, never red, because nothing the writer did is wrong.
 */
export class SurfaceBoundary extends Component<
  SurfaceBoundaryProps,
  { error: boolean }
> {
  state = { error: false };

  static getDerivedStateFromError = () => ({ error: true });

  componentDidCatch() {
    this.props.onError();
  }

  render() {
    const { fallback, children, name, onRetry } = this.props;
    if (!this.state.error) {
      return <Suspense fallback={fallback}>{children}</Suspense>;
    }
    // No padding of its own: the popover around it has it (design pass §12).
    return name ? (
      <p className="flex items-center gap-2 text-sm" role="status">
        <CircleAlertIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        {
          // i18n: {name} names the part that failed, such as “colours” or “the table picker”.
          t("core.load.surface", "Couldn’t load {name}.", { name })
        }
        <Button
          size="sm"
          variant="outline"
          className="ms-auto"
          onClick={() => {
            this.setState({ error: false });
            onRetry?.();
          }}
        >
          {t("core.retry", "Retry")}
        </Button>
      </p>
    ) : (
      fallback
    );
  }
}

/**
 * A surface chunk that can fail to load (offline, or a deploy replaced it),
 * rendered inside its own `SurfaceBoundary`. React keeps a rejected
 * `lazy()` for good, so the boundary's `onError` swaps in a fresh one and
 * Retry, or the next mount, fetches the chunk again. Swapping any earlier
 * (in the rejection) would make React's retry render start a new fetch at
 * once, in a loop. Retry re-renders this wrapper as well as the boundary:
 * the boundary's children were made from the rejected `lazy()`. The
 * surface renders once its CSS applies (`stylesApplied`), so Safari never
 * shows it unstyled.
 */
export function lazySurface<P extends object>(
  load: () => Promise<ComponentType<P>>,
  fallback?: ReactNode,
  name?: string | ((props: P) => string),
) {
  const make = () =>
    lazy(() =>
      load().then((loaded) =>
        stylesApplied().then(() => ({ default: loaded })),
      ),
    );
  let Lazy = make();
  const swap = () => {
    Lazy = make();
  };
  // biome-ignore lint/correctness/noComponentHookFactories: called once per surface at module level, like `lazy()` itself
  return function LazySurface(props: P) {
    const [, setAttempt] = useState(0);
    return (
      <SurfaceBoundary
        fallback={fallback}
        onError={swap}
        name={typeof name === "function" ? name(props) : name}
        onRetry={() => setAttempt((n) => n + 1)}
      >
        <Lazy {...props} />
      </SurfaceBoundary>
    );
  };
}
