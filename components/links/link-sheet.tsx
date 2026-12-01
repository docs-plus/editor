"use client";

/**
 * The link card as a bottom sheet (search-linking §4.5a, Phone): a
 * long-press on a document link (`lib/links/link-long-press.ts`) opens the
 * same body as the hover card and the dialog, with every action as a 44px
 * row instead of the footer and ⋯. A lazy chunk with its own small React
 * root, like the word count, so nothing in the editor shell waits for it.
 *
 * - `components/ui/sheet`: modal, focus kept inside, Esc and the scrim
 *   close it. The page behind it is `inert` while it is open.
 * - Initial focus: the first row; the sheet itself when nothing opens
 *   (Not available), so Remove Link is never focused by default.
 * - Focus returns to the link while reading, and to nothing while editing:
 *   focusing the editor on a phone would raise the keyboard.
 */
import "./link-sheet.css";

import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";

import { Sheet, SheetContent } from "@/components/ui/sheet";
import { CARD_ICONS } from "@/lib/links/card-icons";
import {
  isDirectionalIcon,
  type LinkCardAction,
  type LinkCardModel,
  renderLinkCardBody,
} from "@/lib/links/link-card";
import { buildIconSvg } from "@/lib/links/link-icon";
import type { LinkSheetRequest } from "@/lib/links/link-sheet-types";

interface SheetState {
  request: LinkSheetRequest | null;
  model: LinkCardModel | null;
  open: boolean;
}

let state: SheetState = { request: null, model: null, open: false };
const listeners = new Set<() => void>();

function update(next: Partial<SheetState>): void {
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

let root: Root | null = null;
let serial = 0;

function setInert(page: HTMLElement | null, inert: boolean) {
  if (page?.isConnected) page.inert = inert;
}

/** Opens the sheet for one link (the host's `openSheet`). */
export function openLinkSheet(request: LinkSheetRequest): void {
  if (!root) {
    const container = document.createElement("div");
    container.setAttribute("data-link-sheet-host", "");
    document.body.append(container);
    root = createRoot(container);
    root.render(<LinkSheetHost />);
  }
  setInert(state.request?.page ?? null, false);
  const mine = ++serial;
  update({ request, model: request.model, open: true });
  setInert(request.page, true);
  void request.moreDetails?.then((details) => {
    if (details && mine === serial && state.open) {
      update({ model: { ...request.model, details } });
    }
  });
}

/** The card body (shared DOM) inside the sheet. */
function Body({ model, titleId }: { model: LinkCardModel; titleId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.replaceChildren(
      renderLinkCardBody(model, titleId, Date.now()),
    );
  }, [model, titleId]);
  return <div ref={ref} className="doc-link-sheet-body" />;
}

function Icon({ action }: { action: LinkCardAction }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const svg = buildIconSvg(CARD_ICONS[action.icon]);
    svg.setAttribute("aria-hidden", "true");
    ref.current?.replaceChildren(svg);
  }, [action.icon]);
  return <span ref={ref} className="doc-link-sheet-icon" aria-hidden="true" />;
}

function LinkSheetHost() {
  const { request, model, open } = useSyncExternalStore(
    subscribe,
    getState,
    getState,
  );
  const titleId = useId();
  const popupRef = useRef<HTMLDivElement>(null);
  const firstRowRef = useRef<HTMLButtonElement>(null);
  if (!request || !model) return null;
  const groups = request.actionsFor(model);
  const opens = ["resolves", "in_trash", "here"].includes(model.state.state);
  const close = () => {
    update({ open: false });
    setInert(request.page, false);
  };
  let first = true;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) update({ request: null, model: null });
      }}
    >
      <SheetContent
        ref={popupRef}
        keyboard={false}
        aria-labelledby={titleId}
        className="doc-link-sheet"
        data-link-state={model.state.state}
        // Nothing opens (Not available): the sheet, never Remove Link.
        initialFocus={opens ? firstRowRef : popupRef}
        finalFocus={() =>
          request.returnFocus?.isConnected ? request.returnFocus : false
        }
      >
        <Body model={model} titleId={titleId} />
        {groups.length > 0 ? (
          <div
            className="doc-link-sheet-actions"
            role="group"
            aria-label="Link actions"
          >
            {groups.map((group, index) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed order
                key={index}
                className="doc-link-sheet-group"
              >
                {group.map((action) => {
                  const isFirst = first;
                  first = false;
                  return (
                    <button
                      key={action.label}
                      ref={isFirst ? firstRowRef : undefined}
                      type="button"
                      className="doc-link-sheet-row"
                      data-directional={
                        isDirectionalIcon(action.icon) ? "" : undefined
                      }
                      onClick={() => {
                        close();
                        action.run();
                      }}
                    >
                      <Icon action={action} />
                      <span>{action.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
