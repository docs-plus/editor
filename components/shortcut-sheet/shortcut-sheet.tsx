"use client";

/**
 * The keyboard shortcut sheet (onboarding design §2.2, §5.3; OB2): every
 * key, generated from the action registry and the app keymap, grouped,
 * with a filter. A lazy chunk, loaded on open by `ShortcutSheetLoader`;
 * read-only (preferences design §2.3: no remapping).
 */
import "./shortcut-sheet.css";

import { useId, useMemo, useState } from "react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { AppKeyTarget } from "@/lib/app-keymap";
import { editorActions } from "@/lib/editor-actions";
import { formatKeyCombo } from "@/lib/editor-actions/key-combo";

import {
  buildShortcutSections,
  filterSections,
  type SheetRow,
  spokenCombo,
} from "./shortcut-rows";

export interface ShortcutSheetProps {
  target: AppKeyTarget;
  mac: boolean;
  onClose: () => void;
}

/** The installed web app (no browser tab of its own around it). */
const standalone = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia(
    "(display-mode: standalone), (display-mode: window-controls-overlay)",
  ).matches;

export function ShortcutSheet({ target, mac, onClose }: ShortcutSheetProps) {
  const [query, setQuery] = useState("");
  const sections = useMemo(
    () =>
      buildShortcutSections({
        actions: editorActions.list(),
        target,
        mac,
        standalone: standalone(),
      }),
    [target, mac],
  );
  const shown = (row: SheetRow) =>
    row.combo ? formatKeyCombo(row.combo, mac) : (row.markdown ?? "");
  const visible = filterSections(sections, query, shown);
  const count = visible.reduce((sum, section) => sum + section.rows.length, 0);
  const headingId = useId();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="shortcut-sheet"
        showCloseButton
        data-shortcut-sheet=""
        data-testid="shortcut-sheet"
      >
        <DialogTitle id={headingId}>Keyboard shortcuts</DialogTitle>
        <input
          className="shortcut-sheet-filter"
          type="search"
          autoFocus
          placeholder="Filter shortcuts"
          aria-label="Filter shortcuts"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <p className="shortcut-sheet-count" role="status" aria-live="polite">
          {count === 1 ? "1 shortcut" : `${count} shortcuts`}
        </p>
        {/* Scrolls on its own, so it takes focus for the arrow keys. */}
        <section
          className="shortcut-sheet-groups"
          aria-label="Shortcuts"
          tabIndex={0}
        >
          {visible.length === 0 ? (
            <p className="shortcut-sheet-empty">
              No shortcuts match “{query.trim()}”.
            </p>
          ) : null}
          {visible.map((section) => (
            <div key={section.group} className="shortcut-sheet-group">
              <h3>{section.group}</h3>
              <dl>
                {section.rows.map((row) => (
                  <div key={row.key} className="shortcut-sheet-row">
                    <dt>{row.label}</dt>
                    <dd>
                      {row.combo ? (
                        // The glyphs for the eye, the keys in words for a
                        // screen reader ("Command Shift 7", §5.3).
                        <kbd dir="ltr">
                          <span aria-hidden="true">
                            {formatKeyCombo(row.combo, mac)}
                          </span>
                          <span className="shortcut-sheet-sr">
                            {spokenCombo(row.combo, mac)}
                          </span>
                        </kbd>
                      ) : (
                        <kbd dir="ltr" className="shortcut-sheet-md">
                          {row.markdown?.trimEnd()}
                          {row.markdown?.endsWith(" ") ? (
                            <span className="shortcut-sheet-space"> space</span>
                          ) : null}
                        </kbd>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </section>
      </DialogContent>
    </Dialog>
  );
}
