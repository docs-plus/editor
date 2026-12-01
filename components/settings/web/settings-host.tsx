"use client";

/**
 * The web Settings dialog (W13; preferences design §4.2, §4.7), a lazy
 * chunk fetched on first open. It mounts its own small React root, like
 * the Page popover (`page-host.tsx`), so nothing in the editor shell waits
 * for it, and it imports nothing new from the editor chunk: every pane
 * reads and writes through the prefs, theme, identity and consent stores.
 *
 * - ≥ 640 px: a modal Dialog, 640 × min(560 px, 90 vh), with the panes as a
 *   vertical `tablist` on the left (↑ ↓ Home End, automatic activation).
 *   It opens on the pane its opener named, else the last one used
 *   (`ui.settingsPane`).
 * - < 640 px: a full-height Sheet that opens on the pane list (or on the
 *   named pane); choosing a pane drills in, and Back returns.
 * - Opened by ⋯ › Settings…, the palette and the Page popover's "Page
 *   settings…". Focus goes back to whatever held it before.
 */
import "../settings.css";
import "./web-settings.css";

import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
} from "react";
import { createRoot, type Root } from "react-dom/client";

import { NewTabPrivacyLink } from "@/components/site-page/privacy-link";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ArrowLeftIcon, ChevronRightIcon, CloseIcon } from "@/lib/icons";
import {
  WEB_PANE_LABELS,
  WEB_SETTINGS_PANES,
  type WebSettingsPane,
} from "@/lib/prefs/web-settings-panes";
import {
  REMEMBER_CHOICES_ENABLED,
  readChoice,
  rememberChoice,
} from "@/lib/remembered-choice";
import { whenGone } from "@/lib/when-gone";

import { stepPane } from "../pane-keys";
import { PagePane } from "../panes/page-pane";
import { WritingPane } from "../panes/writing-pane";
import { SETTINGS_PANE_CHOICE } from "./last-pane";
import { PrivacyPane } from "./privacy-pane";
import { WebGeneralPane } from "./web-general-pane";

/** Below this width the dialog is a full-height sheet (§4.2). */
export const WIDE_QUERY = "(min-width: 640px)";

export const NO_SAVE_LINE =
  "This site doesn't save settings. They reset when you reload.";

interface HostState {
  open: boolean;
  /** The pane shown; null is the sheet's pane list. */
  pane: WebSettingsPane | null;
  /** Where focus goes back to when the dialog closes. */
  returnTo: HTMLElement | null;
}

let state: HostState = { open: false, pane: null, returnTo: null };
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

const isWide = () =>
  typeof window.matchMedia !== "function" ||
  window.matchMedia(WIDE_QUERY).matches;

const subscribeWide = (listener: () => void) => {
  if (typeof window.matchMedia !== "function") return () => {};
  const list = window.matchMedia(WIDE_QUERY);
  list.addEventListener("change", listener);
  return () => list.removeEventListener("change", listener);
};

/** Shows a pane, and remembers it as the last one used. */
function choose(pane: WebSettingsPane | null): void {
  if (pane) rememberChoice(SETTINGS_PANE_CHOICE, pane);
  update({ pane });
}

let root: Root | null = null;

/**
 * Opens Settings on `pane` (else the last pane used, or the sheet's list),
 * once `closing` (the menu, palette or popover that asked) has gone.
 */
export async function openSettings(
  pane: WebSettingsPane | null = null,
  closing: Element | null = null,
): Promise<void> {
  if (!root) {
    const container = document.createElement("div");
    container.setAttribute("data-settings-host", "");
    document.body.append(container);
    root = createRoot(container);
    root.render(<SettingsHost />);
  }
  await whenGone(closing);
  const active = document.activeElement;
  const shown =
    pane ?? (isWide() ? readChoice(SETTINGS_PANE_CHOICE).last : null);
  if (pane) rememberChoice(SETTINGS_PANE_CHOICE, pane);
  update({
    open: true,
    pane: shown,
    returnTo:
      active instanceof HTMLElement && active !== document.body ? active : null,
  });
}

const close = () => update({ open: false });

function PaneBody({ pane }: { pane: WebSettingsPane }) {
  if (pane === "general") return <WebGeneralPane />;
  if (pane === "page") return <PagePane place="browser" />;
  if (pane === "writing") return <WritingPane place="browser" />;
  return <PrivacyPane />;
}

/** The R=0 line under every pane title (§4.2 "Kill switch"). */
function NoSaveLine() {
  return REMEMBER_CHOICES_ENABLED ? null : (
    <p className="st-hint wst-no-save">{NO_SAVE_LINE}</p>
  );
}

/** About, Privacy and Licences: the web has no About pane (§4.2). */
function Footer() {
  const newTab = <span className="sr-only"> (opens in a new tab)</span>;
  const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noopener" className="wst-link">
      {text}
      {newTab}
    </a>
  );
  return (
    <nav aria-label="About TinyDocy" className="wst-footer">
      {link("/about", "About")}
      <NewTabPrivacyLink className="wst-link">
        Privacy
        {newTab}
      </NewTabPrivacyLink>
      {link("/licenses", "Licences")}
    </nav>
  );
}

function WideSettings({
  pane,
  finalFocus,
}: {
  pane: WebSettingsPane;
  finalFocus: () => HTMLElement | boolean;
}) {
  const tabs = useRef(new Map<WebSettingsPane, HTMLButtonElement>());
  const selected = useRef<HTMLButtonElement | null>(null);
  const baseId = useId();

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = stepPane(WEB_SETTINGS_PANES, pane, event.key);
    if (!next) return;
    event.preventDefault();
    choose(next);
    tabs.current.get(next)?.focus();
  };

  return (
    <DialogContent
      className="wst-dialog"
      showCloseButton={false}
      initialFocus={selected}
      finalFocus={finalFocus}
      data-web-settings=""
    >
      <header className="wst-header">
        <DialogTitle className="wst-title">Settings</DialogTitle>
        <DialogClose
          render={<Button variant="ghost" size="icon-sm" aria-label="Close" />}
        >
          <CloseIcon aria-hidden="true" />
        </DialogClose>
      </header>
      <div className="wst-body">
        <div
          className="st-nav wst-nav"
          role="tablist"
          aria-orientation="vertical"
          aria-label="Settings"
        >
          {WEB_SETTINGS_PANES.map((id) => (
            <button
              key={id}
              ref={(node) => {
                if (node) tabs.current.set(id, node);
                else tabs.current.delete(id);
                if (id === pane) selected.current = node;
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${id}`}
              aria-selected={id === pane}
              aria-controls={`${baseId}-panel`}
              tabIndex={id === pane ? 0 : -1}
              className="st-tab"
              onClick={() => choose(id)}
              onKeyDown={onTabKey}
            >
              {WEB_PANE_LABELS[id]}
            </button>
          ))}
        </div>
        <section
          id={`${baseId}-panel`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${pane}`}
          className="st-pane wst-pane"
          data-pane={pane}
        >
          <h2 className="st-title">{WEB_PANE_LABELS[pane]}</h2>
          <NoSaveLine />
          <PaneBody pane={pane} />
        </section>
      </div>
      <Footer />
    </DialogContent>
  );
}

function NarrowSettings({
  pane,
  finalFocus,
}: {
  pane: WebSettingsPane | null;
  finalFocus: () => HTMLElement | boolean;
}) {
  const items = useRef(new Map<WebSettingsPane, HTMLButtonElement>());
  const back = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement | null>(null);
  /** The pane Back left, whose row takes focus on the list. */
  const left = useRef<WebSettingsPane | null>(null);

  // Drilling in focuses Back; Back focuses the row it came from.
  useEffect(() => {
    if (pane) back.current?.focus();
    else if (left.current) items.current.get(left.current)?.focus();
  }, [pane]);

  let content: ReactNode;
  if (pane) {
    content = (
      <section
        className="st-pane wst-pane"
        data-pane={pane}
        aria-label={WEB_PANE_LABELS[pane]}
      >
        <NoSaveLine />
        <PaneBody pane={pane} />
      </section>
    );
  } else {
    content = (
      <ul className="wst-list">
        {WEB_SETTINGS_PANES.map((id, index) => (
          <li key={id}>
            <button
              ref={(node) => {
                if (node) items.current.set(id, node);
                else items.current.delete(id);
                if (index === 0) first.current = node;
              }}
              type="button"
              className="wst-list-item"
              onClick={() => choose(id)}
            >
              <span>{WEB_PANE_LABELS[id]}</span>
              <ChevronRightIcon aria-hidden="true" className="wst-chevron" />
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <SheetContent
      className="wst-sheet"
      initialFocus={pane ? back : first}
      finalFocus={finalFocus}
      data-web-settings=""
    >
      <SheetHeader className="wst-sheet-header">
        {pane ? (
          <Button
            ref={back}
            variant="ghost"
            size="sm"
            className="wst-back"
            onClick={() => {
              left.current = pane;
              choose(null);
            }}
          >
            <ArrowLeftIcon aria-hidden="true" className="wst-back-icon" />
            Settings
          </Button>
        ) : null}
        <SheetTitle className="wst-title">
          {pane ? (
            <>
              <span className="sr-only">Settings: </span>
              {WEB_PANE_LABELS[pane]}
            </>
          ) : (
            "Settings"
          )}
        </SheetTitle>
        <SheetClose render={<Button variant="ghost" size="sm" />}>
          Done
        </SheetClose>
      </SheetHeader>
      <div className="wst-sheet-body">{content}</div>
      <Footer />
    </SheetContent>
  );
}

function SettingsHost() {
  const { open, pane, returnTo } = useSyncExternalStore(subscribe, getState);
  const wide = useSyncExternalStore(subscribeWide, isWide, () => true);
  const finalFocus = () => (returnTo?.isConnected ? returnTo : true);
  const onOpenChange = (next: boolean) => {
    if (!next) close();
  };
  const onOpenChangeComplete = (next: boolean) => {
    if (!next) update({ returnTo: null });
  };

  if (wide) {
    return (
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        onOpenChangeComplete={onOpenChangeComplete}
      >
        <WideSettings
          pane={pane ?? readChoice(SETTINGS_PANE_CHOICE).last}
          finalFocus={finalFocus}
        />
      </Dialog>
    );
  }
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <NarrowSettings pane={pane} finalFocus={finalFocus} />
    </Sheet>
  );
}
