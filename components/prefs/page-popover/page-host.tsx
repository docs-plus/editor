"use client";

import "./page-popover.scss";

import type { Editor } from "@tiptap/core";
import { type Ref, useRef, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { isReadingMode, setReadingMode } from "@/lib/prefs/reading-mode";

import { PagePanel, useReadingMode } from "./page-panel";

// ⋯ › Page width reads and writes through this chunk too.
export { choosePageKnob, currentPageWidth } from "@/lib/prefs/page-choices";

/*
 * The Page popover's lazy chunk (preferences design §4.3, §5.14): ⋯ › Page…
 * opens it beside ⋯, and the phone's Aa sheet as a sheet. It mounts its own
 * small React root on first open, so no host in the editor shell (and no
 * byte in the editor chunk) waits for it; it reads and writes through the
 * prefs store; ⋯ hands it the outline toggle.
 */

export type PageSurface =
  | {
      kind: "popover";
      /** ⋯, which the popover sits beside and returns focus to. */
      anchor: HTMLElement;
      /** That toolbar's editor, whose outline the panel shows. */
      editor: Editor | null;
      /**
       * Toggles that editor's outline (the registry's `view.outline`),
       * handed over by ⋯: importing the intents here would split them out
       * of the editor chunk group.
       */
      toggleOutline: () => void;
    }
  | { kind: "sheet" };

interface HostState {
  surface: PageSurface | null;
  open: boolean;
  /** Where focus goes back to when the surface (or reading mode) closes. */
  returnTo: HTMLElement | null;
}

let state: HostState = { surface: null, open: false, returnTo: null };
const listeners = new Set<() => void>();

function update(next: Partial<HostState>): void {
  state = { ...state, ...next };
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const getState = () => state;
const close = () => update({ open: false });

/**
 * Once the close has finished: drop the surface, so a closed popover keeps
 * no editor, ⋯ or outline toggle alive. Where focus goes back to stays
 * only while reading mode still needs it for its exit button.
 */
const closed = (open: boolean) => {
  if (open) return;
  update({ surface: null, returnTo: isReadingMode() ? state.returnTo : null });
};

/**
 * Resolves once `element` (the closing ⋯ menu or Aa sheet) has left the
 * page and handed focus back, at most 1 s: opening earlier would let its
 * focus return land after ours.
 */
const gone = (element: Element | null) =>
  new Promise<void>((resolve) => {
    const start = performance.now();
    const check = () => {
      if (!element?.isConnected || performance.now() - start > 1000) {
        requestAnimationFrame(() => resolve());
      } else requestAnimationFrame(check);
    };
    check();
  });

let root: Root | null = null;

/** Opens the Page popover or sheet, once `closing` has gone. */
export async function openPage(
  surface: PageSurface,
  closing: Element | null = null,
): Promise<void> {
  if (!root) {
    const container = document.createElement("div");
    container.setAttribute("data-page-host", "");
    document.body.append(container);
    root = createRoot(container);
    root.render(<PageHost />);
  }
  await gone(closing);
  const active = document.activeElement;
  const returnTo =
    surface.kind === "popover"
      ? surface.anchor
      : active instanceof HTMLElement && active !== document.body
        ? active
        : null;
  update({ surface, open: true, returnTo });
}

/**
 * Reading mode hides the toolbar, and with it ⋯ and the phone bar, so a
 * button at the top of the window turns it off (§2.1 row 13). Focus then
 * goes back to the control that opened the panel.
 */
function ReadingModeExit({
  ref,
  returnTo,
}: {
  ref: Ref<HTMLButtonElement>;
  returnTo: HTMLElement | null;
}) {
  const reading = useReadingMode();
  if (!reading) return null;
  return (
    <Button
      ref={ref}
      variant="outline"
      size="sm"
      className="page-reading-exit"
      onClick={() => {
        setReadingMode(false);
        if (returnTo?.isConnected) returnTo.focus();
        update({ returnTo: null });
      }}
    >
      Exit reading mode
    </Button>
  );
}

function PageHost() {
  const { surface, open, returnTo } = useSyncExternalStore(subscribe, getState);
  const exitRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  // Esc or Done: back to ⋯ (or Aa). Into reading mode: to its exit
  // button, since the toolbar is hidden. A click outside that already put
  // focus somewhere (the text, a field) keeps it there, so typing goes on.
  const finalFocus = () => {
    if (isReadingMode()) return exitRef.current ?? true;
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      !popupRef.current?.contains(active)
    ) {
      return false;
    }
    return returnTo?.isConnected ? returnTo : true;
  };
  const onOpenChange = (next: boolean) => {
    if (!next) close();
  };
  return (
    <>
      {surface?.kind === "popover" ? (
        <Popover
          open={open}
          onOpenChange={onOpenChange}
          onOpenChangeComplete={closed}
          modal="trap-focus"
        >
          <PopoverContent
            ref={popupRef}
            anchor={surface.anchor}
            align="end"
            sideOffset={6}
            finalFocus={finalFocus}
            className="page-popover"
          >
            <PopoverTitle className="page-title">Page</PopoverTitle>
            <PagePanel
              editor={surface.editor}
              toggleOutline={surface.toggleOutline}
              onReadingMode={close}
            />
          </PopoverContent>
        </Popover>
      ) : null}
      {surface?.kind === "sheet" ? (
        <Sheet
          open={open}
          onOpenChange={onOpenChange}
          onOpenChangeComplete={closed}
        >
          <SheetContent
            ref={popupRef}
            keyboard={false}
            finalFocus={finalFocus}
            className="page-sheet"
          >
            <SheetHeader>
              <SheetTitle className="page-title page-sheet-title">
                Page
              </SheetTitle>
              <SheetClose render={<Button variant="ghost" size="sm" />}>
                Done
              </SheetClose>
            </SheetHeader>
            <PagePanel editor={null} onReadingMode={close} />
          </SheetContent>
        </Sheet>
      ) : null}
      <ReadingModeExit ref={exitRef} returnTo={returnTo} />
    </>
  );
}
