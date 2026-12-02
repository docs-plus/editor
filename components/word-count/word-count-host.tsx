"use client";

import "./word-count.scss";

import type { Editor } from "@tiptap/core";
import { useSyncExternalStore } from "react";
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
import { loadFormatter, t } from "@/lib/i18n/format";
import { linkedFromCount, revealLinkedFrom } from "@/lib/linked-from-events";
import { whenGone } from "@/lib/when-gone";
import { countWords, type TextCount } from "@/lib/word-count";

/*
 * Word count (details spec E3, P2.12): a popover beside ⋯ where the
 * toolbar has one, else a bottom sheet (phones: Aa › Word count). A lazy
 * chunk with its own small React root, like the Page popover, so nothing
 * in the editor shell waits for it. It counts once, when it opens, never
 * on a keystroke: the selection when there is one, beside the document.
 */

/** ⋯, the popover's anchor, when the toolbar shows it. */
const MORE_TRIGGER = '[data-toolbar-group="more"] [aria-haspopup="menu"]';

interface Counts {
  document: TextCount;
  /** The selection's count, when the writer has one. */
  selection: TextCount | null;
  /**
   * Documents linking here (LK4), when the page shows Linked from (library
   * hosts); null in the web sandbox, which has none.
   */
  linkedFrom: number | null;
}

interface HostState {
  counts: Counts | null;
  anchor: HTMLElement | null;
  open: boolean;
  returnTo: HTMLElement | null;
  /** "Linked from N documents" was picked: reveal it once closed. */
  reveal: boolean;
}

let state: HostState = {
  counts: null,
  anchor: null,
  open: false,
  returnTo: null,
  reveal: false,
};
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

/**
 * Once the close has finished: drop the counts, ⋯ and the focus target, so
 * a closed surface keeps nothing of the page alive.
 */
const closed = (open: boolean) => {
  if (open) return;
  const { reveal, returnTo } = state;
  update({ counts: null, anchor: null, returnTo: null, reveal: false });
  // The next frame, once the popover is gone: the section's row takes
  // focus (the close hands nothing back while a reveal is pending). If the
  // section went away meanwhile (the document changed), focus goes back
  // where the popover would have put it, never to nowhere.
  if (reveal) {
    requestAnimationFrame(() => {
      if (!revealLinkedFrom() && returnTo?.isConnected) returnTo.focus();
    });
  }
};

/** The document's count, and the selection's when there is one. */
export function countEditor(editor: Editor): Counts {
  const { doc, selection } = editor.state;
  return {
    document: countWords(doc),
    selection: selection.empty
      ? null
      : countWords(doc, { from: selection.from, to: selection.to }),
    linkedFrom: linkedFromCount(),
  };
}

/** Shown on the page; `checkVisibility` is missing before Safari 17.4. */
const visible = (element: HTMLElement | null) =>
  element?.isConnected && (element.checkVisibility?.() ?? true)
    ? element
    : null;

let root: Root | null = null;

/**
 * Opens the word count for `editor`, once `closing` (the ⋯ menu, the
 * palette or the Aa sheet that ran it) has gone and handed focus back.
 * Focus returns to where that left it (the editor, or ⋯).
 */
export async function openWordCount(
  editor: Editor,
  closing: Element | null = null,
): Promise<void> {
  // Its counts are plurals: the ICU engine first (one shared chunk, #404).
  await loadFormatter();
  if (!root) {
    const container = document.createElement("div");
    container.setAttribute("data-word-count-host", "");
    document.body.append(container);
    root = createRoot(container);
    root.render(<WordCountHost />);
  }
  const counts = countEditor(editor);
  await whenGone(closing);
  const active = document.activeElement;
  update({
    counts,
    anchor: visible(document.querySelector<HTMLElement>(MORE_TRIGGER)),
    open: true,
    returnTo:
      active instanceof HTMLElement && active !== document.body ? active : null,
  });
}

const number = new Intl.NumberFormat();

/** "1,204", or "12 of 1,204" for a selection. */
function figure(counts: Counts, key: keyof TextCount): string {
  const whole = number.format(counts.document[key]);
  return counts.selection
    ? t("menus.wordCount.part", "{part} of {whole}", {
        part: number.format(counts.selection[key]),
        whole,
      })
    : whole;
}

const ROWS: readonly [keyof TextCount, () => string][] = [
  ["words", () => t("menus.wordCount.words", "Words")],
  ["characters", () => t("menus.wordCount.characters", "Characters")],
  [
    "charactersWithoutSpaces",
    () => t("menus.wordCount.noSpaces", "Characters without spaces"),
  ],
];

function WordCountPanel({ counts }: { counts: Counts }) {
  return (
    <div className="word-count-panel">
      <p className="word-count-scope">
        {counts.selection
          ? t("menus.wordCount.inSelection", "In the selection")
          : t("menus.wordCount.inDocument", "In this document")}
      </p>
      <dl className="word-count-list">
        {ROWS.map(([key, label]) => (
          <div key={key} className="word-count-row">
            <dt>{label()}</dt>
            <dd data-count={key}>{figure(counts, key)}</dd>
          </div>
        ))}
      </dl>
      {counts.linkedFrom ? (
        <button
          type="button"
          role="link"
          className="word-count-linked-from"
          onClick={() => update({ open: false, reveal: true })}
        >
          {t(
            "menus.wordCount.linkedFrom",
            "Linked from {count, plural, one {# document} other {# documents}}",
            { count: counts.linkedFrom },
          )}
        </button>
      ) : null}
    </div>
  );
}

function WordCountHost() {
  const { counts, anchor, open, returnTo } = useSyncExternalStore(
    subscribe,
    getState,
    getState,
  );
  // A pending reveal takes focus itself: hand nothing back.
  const finalFocus = () =>
    getState().reveal ? false : returnTo?.isConnected ? returnTo : true;
  const onOpenChange = (next: boolean) => {
    if (!next) update({ open: false });
  };
  if (!counts) return null;
  return anchor ? (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={closed}
      modal="trap-focus"
    >
      <PopoverContent
        anchor={anchor}
        align="end"
        sideOffset={6}
        finalFocus={finalFocus}
        className="word-count-popover"
      >
        <PopoverTitle className="word-count-title">
          {t("menus.wordCount.title", "Word count")}
        </PopoverTitle>
        <WordCountPanel counts={counts} />
      </PopoverContent>
    </Popover>
  ) : (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={closed}
    >
      <SheetContent
        keyboard={false}
        finalFocus={finalFocus}
        className="word-count-sheet"
      >
        <SheetHeader>
          <SheetTitle className="word-count-title word-count-sheet-title">
            {t("menus.wordCount.title", "Word count")}
          </SheetTitle>
          <SheetClose render={<Button variant="ghost" size="sm" />}>
            {t("menus.wordCount.done", "Done")}
          </SheetClose>
        </SheetHeader>
        <WordCountPanel counts={counts} />
      </SheetContent>
    </Sheet>
  );
}
