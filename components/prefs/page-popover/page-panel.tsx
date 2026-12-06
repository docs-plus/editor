"use client";

import type { Editor } from "@tiptap/core";
import {
  type ReactNode,
  useCallback,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import {
  docWidthOf,
  docWidthTarget,
  subscribeDocWidths,
} from "@/lib/prefs/doc-width";
import {
  applyWidthToAll,
  choosePage,
  choosePageKnob,
  choosePageWidth,
  pageWidthOf,
  resetDocWidth,
  stepPageTextSize,
} from "@/lib/prefs/page-choices";
import {
  CLASSIC_LINE,
  FONT_LABELS,
  FONT_ORDER,
  LETTER_LABELS,
  NOT_SAVED_LINE,
  SCOPE_LINE,
  SPACING_LABELS,
  STYLE_COPY,
  WIDTH_HINTS,
  WIDTH_LABELS,
  WIDTH_ORDER,
} from "@/lib/prefs/page-copy";
import { isReadingMode, setReadingMode } from "@/lib/prefs/reading-mode";
import {
  CLASSIC_TEXT_SIZE,
  effectivePage,
  LETTER_SPACINGS,
  PAGE_STYLE_IDS,
  PAGE_WIDTHS,
  type PageFont,
  type PageStyleId,
  type PageWidth,
  SPACINGS,
  TEXT_SIZES,
} from "@/lib/prefs/schema";
import { getPrefs, subscribePrefs } from "@/lib/prefs/store-web";
import { closingSurface } from "@/lib/when-gone";

import { PageSwitch, Segmented } from "./controls";
import { LargerTextIcon, SmallerTextIcon } from "./text-size-icons";

/** `NEXT_PUBLIC_REMEMBER_CHOICES`: 0 keeps every choice for this tab only. */
const REMEMBER = process.env.NEXT_PUBLIC_REMEMBER_CHOICES !== "0";

const WIDTH_OPTIONS = PAGE_WIDTHS.map(
  (width) => [width, WIDTH_LABELS[width]] as const,
);
const SPACING_OPTIONS = SPACINGS.map(
  (spacing) => [spacing, SPACING_LABELS[spacing]] as const,
);
const LETTER_OPTIONS = LETTER_SPACINGS.map(
  (letters) => [letters, LETTER_LABELS[letters]] as const,
);

type SettingsOpener = {
  invoke(channel: "settings.open", args: { pane: "page" }): unknown;
};

/**
 * The web Settings dialog (W13), dark: dropped without the flag. Its check
 * and copy are inline: importing `lib/prefs/web-settings-panes` here would
 * share it with the palette's chunk and split both.
 */
const SETTINGS_LOAD_FAILED =
  "Settings couldn't open. Check your connection and try again.";
const webSettingsOn = () =>
  process.env.NEXT_PUBLIC_WEB_SETTINGS === "1" ||
  (process.env.NODE_ENV !== "production" &&
    window.__TINYDOCY_WEB_SETTINGS === true);
const loadWebSettings =
  process.env.NEXT_PUBLIC_APP_TARGET !== "desktop" &&
  (process.env.NEXT_PUBLIC_WEB_SETTINGS === "1" ||
    process.env.NODE_ENV !== "production")
    ? () => import("@/components/settings/web/settings-host")
    : null;

/**
 * "Page settings…" (§4.3): the desktop app opens Settings › Page. With the
 * web Settings dialog on (`NEXT_PUBLIC_WEB_SETTINGS`), the web closes this
 * surface (`onLeave`) and opens the dialog on Page, which hands focus back
 * to where this surface returned it; off, the web has no link.
 */
function pageSettingsOpener(onLeave?: () => void): (() => void) | null {
  const bridge = (window as { tinydocy?: SettingsOpener }).tinydocy;
  if (bridge)
    return () => void bridge.invoke("settings.open", { pane: "page" });
  const load = loadWebSettings;
  if (!load || !webSettingsOn()) return null;
  return () => {
    const closing = closingSurface();
    onLeave?.();
    load().then(
      ({ openSettings }) => openSettings("page", closing),
      () => announce(SETTINGS_LOAD_FAILED),
    );
  };
}
const SMALLEST = TEXT_SIZES[0];
const LARGEST = TEXT_SIZES[TEXT_SIZES.length - 1];

export const usePrefs = () => useSyncExternalStore(subscribePrefs, getPrefs);

const subscribeReading = (listener: () => void) => {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributeFilter: ["data-reading"],
  });
  return () => observer.disconnect();
};

/** Reading mode (`data-reading` on `<html>`), per tab and never stored. */
export const useReadingMode = () =>
  useSyncExternalStore(subscribeReading, isReadingMode);

type OutlineState = "none" | "shown" | "hidden";

/**
 * The editor's outline beside the page (§2.1 row 12): offered only where
 * it docks. Below the threshold it is the overlay, which the row's own
 * toggle opens and which starts closed (§5.9), so the panel leaves it out.
 */
function outlineState(editor: Editor | null): OutlineState {
  if (!editor || editor.isDestroyed) return "none";
  const area = editor.view.dom.closest(".editor-with-toc");
  const frame = area?.closest<HTMLElement>(".page-frame");
  if (!area || !frame) return "none";
  const panel = area.querySelector(":scope > .outline-panel");
  if (panel) {
    return panel.getAttribute("data-mode") === "docked" ? "shown" : "none";
  }
  const dockMin = Number.parseFloat(
    getComputedStyle(frame).getPropertyValue("--page-dock-min"),
  );
  return frame.getBoundingClientRect().width >= dockMin ? "hidden" : "none";
}

function useOutline(editor: Editor | null): OutlineState {
  const subscribe = useCallback(
    (listener: () => void) => {
      const area = editor?.isDestroyed
        ? null
        : editor?.view.dom.closest(".editor-with-toc");
      const observer = new MutationObserver(listener);
      if (area) observer.observe(area, { childList: true });
      const unsubscribe = subscribePrefs(listener);
      window.addEventListener("resize", listener);
      return () => {
        observer.disconnect();
        unsubscribe();
        window.removeEventListener("resize", listener);
      };
    },
    [editor],
  );
  return useSyncExternalStore(subscribe, () => outlineState(editor));
}

/** A labelled row: the label above (or beside) its control, the hint under it. */
function Field({
  labelId,
  hintId,
  label,
  hint,
  inline = false,
  className = "",
  children,
}: {
  labelId: string;
  hintId?: string;
  label: string;
  hint?: string;
  inline?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`page-field${inline ? " page-field-inline" : ""} ${className}`}
    >
      <span id={labelId} className="page-label">
        {label}
      </span>
      {children}
      {hint ? (
        <p id={hintId} className="page-hint">
          <bdi>{hint}</bdi>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Text size: A− · "16 px" · A+ in a named group (§4.7). The buttons are
 * icons, so their names ("Smaller text") are the only label (WCAG 2.5.3).
 */
function TextSizeStepper({ size }: { size: number }) {
  const labelId = useId();
  const hintId = useId();
  const atSmallest = size <= SMALLEST;
  const atLargest = size >= LARGEST;
  return (
    <Field
      labelId={labelId}
      hintId={hintId}
      label="Text size"
      hint="To make selected words bigger, use Font size in the toolbar."
      inline
    >
      <div
        role="group"
        aria-labelledby={labelId}
        aria-describedby={hintId}
        className="page-stepper"
      >
        {/* aria-disabled, not disabled: focus stays on the button at a limit. */}
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={atSmallest ? "Smallest text size" : "Smaller text"}
          aria-disabled={atSmallest || undefined}
          onClick={() => {
            if (!atSmallest) stepPageTextSize(-1);
          }}
        >
          <SmallerTextIcon aria-hidden="true" />
        </Button>
        {/* <output> is a polite status: the new size is read once. */}
        <output className="page-stepper-value">{size} px</output>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={atLargest ? "Largest text size" : "Larger text"}
          aria-disabled={atLargest || undefined}
          onClick={() => {
            if (!atLargest) stepPageTextSize(1);
          }}
        >
          <LargerTextIcon aria-hidden="true" />
        </Button>
      </div>
    </Field>
  );
}

/** The desktop app's scope line (§4.6); the web's is `SCOPE_LINE`. */
const COMPUTER_SCOPE_LINE = "For all documents on this computer.";
const DESKTOP = process.env.NEXT_PUBLIC_APP_TARGET === "desktop";

/** The shown document on a library host, and its own width (or null). */
function useDocWidth(): { docId: string | null; own: PageWidth | null } {
  const docId = useSyncExternalStore(
    subscribeDocWidths,
    docWidthTarget,
    () => null,
  );
  const own = useSyncExternalStore(
    subscribeDocWidths,
    () => (docId ? (docWidthOf(docId) ?? null) : null),
    () => null,
  );
  return { docId, own };
}

/** The per-document width line (§4.6). */
function docWidthLine(own: PageWidth, fallback: PageWidth | null): string {
  if (own === "full") return "Full width for this document.";
  const order = WIDTH_ORDER.indexOf(own) - WIDTH_ORDER.indexOf(fallback ?? own);
  return order > 0 ? "Wider than your default." : "Narrower than your default.";
}

/**
 * THIS DOCUMENT (§4.3, library hosts): the popover's Width sets this
 * document. When it differs from the default, the line says how, with
 * "Use for all documents" (the default becomes it) and "Reset".
 */
function ThisDocument({
  own,
  fallback,
}: {
  own: PageWidth | null;
  fallback: PageWidth | null;
}) {
  const ids = { heading: useId(), width: useId(), hint: useId() };
  const width = own ?? fallback;
  const differs = own !== null && own !== fallback;
  return (
    <section aria-labelledby={ids.heading} className="page-section">
      <h3 id={ids.heading} className="page-section-title">
        This document
      </h3>
      <Field
        labelId={ids.width}
        hintId={ids.hint}
        label="Width"
        hint={
          differs
            ? docWidthLine(own, fallback)
            : width
              ? WIDTH_HINTS[width]
              : undefined
        }
        className="page-width-field"
      >
        <Segmented
          labelledBy={ids.width}
          describedBy={width ? ids.hint : undefined}
          value={width}
          options={WIDTH_OPTIONS}
          onChange={choosePageWidth}
        />
      </Field>
      {differs ? (
        <div className="page-doc-actions">
          <Button variant="outline" size="sm" onClick={applyWidthToAll}>
            Use for all documents
          </Button>
          <Button variant="ghost" size="sm" onClick={resetDocWidth}>
            Reset
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/**
 * The Page panel (preferences design §4.3): Style, Text size, Width and
 * Spacing for all documents, then the outline and reading mode. On a
 * library host (`lib/prefs/doc-width.ts`) the popover starts with THIS
 * DOCUMENT, whose Width replaces the app-wide one. Every change applies at once through the prefs store
 * (`page-choices.ts`), never through the editor.
 *
 * Settings › Page (P2.9b, `scope` set) shows the same choices for every
 * document on this computer, without the per-window rows (the outline and
 * reading mode belong to a document window).
 */
export function PagePanel({
  editor,
  toggleOutline,
  onReadingMode,
  onLeave,
  scope,
  afterWidth,
}: {
  /** The editor whose ⋯ opened the panel; none from the phone sheet. */
  editor: Editor | null;
  /** Toggles that editor's outline (from ⋯). */
  toggleOutline?: () => void;
  /** Turning reading mode on hides the toolbar: the surface closes. */
  onReadingMode?: () => void;
  /** Closes the surface before "Page settings…" opens Settings (web). */
  onLeave?: () => void;
  /** Settings' scope line; leaves out the per-window rows. */
  scope?: string;
  /** Under the app-wide Width (Settings › Page: documents with their own). */
  afterWidth?: ReactNode;
}) {
  const { page } = usePrefs();
  const reading = useReadingMode();
  const outline = useOutline(editor);
  const knobs = effectivePage(page);
  const classic = page.style === "classic";
  // Settings shows every row; the popover keeps the rarer ones folded.
  const [adjustOpen, setAdjustOpen] = useState(scope !== undefined);
  const [pageSettings] = useState(() =>
    scope ? null : pageSettingsOpener(onLeave),
  );
  const custom = !classic && Object.keys(page).length > 1;
  const width = pageWidthOf(page);
  const doc = useDocWidth();
  // Settings sets the default only; the popover, this document's width.
  // `classic` (sandbox browsers only) shows the app-wide Width.
  const perDocument = !scope && doc.docId !== null && !classic;
  const ids = {
    scope: useId(),
    style: useId(),
    width: useId(),
    widthHint: useId(),
    spacing: useId(),
    spacingHint: useId(),
    adjust: useId(),
    font: useId(),
    letters: useId(),
    lettersHint: useId(),
    outline: useId(),
    outlineHint: useId(),
    reading: useId(),
    readingHint: useId(),
  };
  const stylesRef = useRef<HTMLDivElement>(null);
  return (
    <div className="page-panel">
      {perDocument ? (
        <>
          <ThisDocument own={doc.own} fallback={width} />
          <hr className="page-separator" />
          <h3 className="page-section-title">All documents</h3>
        </>
      ) : null}
      <p id={ids.scope} className="page-hint page-scope">
        <bdi>
          {REMEMBER
            ? (scope ?? (DESKTOP ? COMPUTER_SCOPE_LINE : SCOPE_LINE))
            : NOT_SAVED_LINE}
        </bdi>
      </p>
      {classic ? (
        <p className="page-classic">
          <bdi>{CLASSIC_LINE}</bdi>
        </p>
      ) : null}

      <Field labelId={ids.style} label="Style">
        <div ref={stylesRef} className="page-styles">
          <Segmented
            labelledBy={ids.style}
            value={classic ? null : page.style}
            options={PAGE_STYLE_IDS.map(
              (id) =>
                [
                  id,
                  custom && id === page.style
                    ? `${STYLE_COPY[id].label} · Custom`
                    : STYLE_COPY[id].label,
                ] as const,
            )}
            onChange={(style) => choosePage({ style })}
          />
          {custom ? (
            <Button
              variant="link"
              size="sm"
              className="page-reset"
              onClick={() => {
                const style = page.style as PageStyleId;
                // The reset removes itself: focus goes to its style.
                stylesRef.current
                  ?.querySelector<HTMLInputElement>(`input[value="${style}"]`)
                  ?.focus();
                choosePage({ style });
              }}
            >
              Reset to {STYLE_COPY[page.style as PageStyleId].label}
            </Button>
          ) : null}
        </div>
        {classic ? null : (
          <p className="page-hint">
            <bdi>{STYLE_COPY[page.style as PageStyleId].hint}</bdi>
          </p>
        )}
      </Field>

      <TextSizeStepper size={knobs?.size ?? CLASSIC_TEXT_SIZE} />

      {/* Phones never show it: below 640 px the page fills the width. On a
          library host it is this document's, above. */}
      {perDocument ? null : (
        <Field
          labelId={ids.width}
          hintId={ids.widthHint}
          label="Width"
          hint={width ? WIDTH_HINTS[width] : undefined}
          className="page-width-field"
        >
          <Segmented
            labelledBy={ids.width}
            describedBy={width ? ids.widthHint : undefined}
            value={width}
            options={WIDTH_OPTIONS}
            onChange={(next) => choosePageKnob("width", next)}
          />
        </Field>
      )}
      {perDocument ? null : afterWidth}

      <button
        type="button"
        className="page-adjust"
        aria-expanded={adjustOpen}
        aria-controls={adjustOpen ? ids.adjust : undefined}
        onClick={() => setAdjustOpen(!adjustOpen)}
      >
        <span aria-hidden="true" className="page-adjust-mark">
          {adjustOpen ? "▾" : "▸"}
        </span>
        Adjust font and spacing
      </button>
      {adjustOpen ? (
        <div id={ids.adjust} className="page-adjust-body">
          <Field labelId={ids.font} label="Font">
            <select
              className="page-select"
              aria-labelledby={ids.font}
              value={knobs?.font ?? ""}
              onChange={(event) =>
                choosePageKnob("font", event.target.value as PageFont)
              }
            >
              {/* The previous look has no font of its own to show. */}
              {knobs ? null : <option value="">Previous look</option>}
              {FONT_ORDER.map((font) => (
                <option key={font} value={font}>
                  {FONT_LABELS[font]}
                </option>
              ))}
            </select>
          </Field>

          <Field
            labelId={ids.spacing}
            hintId={ids.spacingHint}
            label="Spacing"
            hint="Space between lines and paragraphs."
          >
            <Segmented
              labelledBy={ids.spacing}
              describedBy={ids.spacingHint}
              value={knobs?.spacing ?? null}
              options={SPACING_OPTIONS}
              onChange={(next) => choosePageKnob("spacing", next)}
            />
          </Field>

          <Field
            labelId={ids.letters}
            hintId={ids.lettersHint}
            label="Letter spacing"
            hint="Space between letters and words. Wider can help some readers with dyslexia."
          >
            <Segmented
              labelledBy={ids.letters}
              describedBy={ids.lettersHint}
              value={knobs?.letters ?? null}
              options={LETTER_OPTIONS}
              onChange={(next) => choosePageKnob("letters", next)}
            />
          </Field>
        </div>
      ) : null}

      {scope ? null : <hr className="page-separator" />}

      {outline === "none" || !toggleOutline ? null : (
        <Field
          labelId={ids.outline}
          hintId={ids.outlineHint}
          label="Show the outline"
          hint="It docks beside the page when the window has room."
          inline
        >
          <PageSwitch
            labelledBy={ids.outline}
            describedBy={ids.outlineHint}
            checked={outline === "shown"}
            onChange={toggleOutline}
          />
        </Field>
      )}
      {scope ? null : (
        <Field
          labelId={ids.reading}
          hintId={ids.readingHint}
          label="Reading mode"
          hint={`Read without changing anything. For this ${DESKTOP ? "window" : "tab"} only.`}
          inline
        >
          <PageSwitch
            labelledBy={ids.reading}
            describedBy={ids.readingHint}
            checked={reading}
            onChange={(on) => {
              setReadingMode(on);
              if (on) onReadingMode?.();
            }}
          />
        </Field>
      )}
      {pageSettings ? (
        <Button
          variant="link"
          size="sm"
          className="page-settings-link"
          onClick={pageSettings}
        >
          Page settings…
        </Button>
      ) : null}
    </div>
  );
}
