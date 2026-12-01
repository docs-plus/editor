"use client";

/**
 * Settings › General › Your name (P4.0; preferences design §4.1, §5.12).
 * The name and caret colour collaborators see, kept by main in
 * `meta('identity')` and checked there with the F2 rules. Until the first
 * share, join or change here, main has none, and the row shows the
 * renderer's own (`tinydocy-user`, D-A8); a change stores it in both, so
 * the editor's carets follow at once.
 *
 * The name saves on Enter and on blur; the colour on choice. A refused
 * name keeps the field as typed, with the error under it and on
 * `aria-describedby`. "Reset to defaults" never touches either (§4.1).
 */
import { useEffect, useId, useRef, useState } from "react";

import type {
  IdentityValue,
  TinydocyBridge,
} from "@/desktop/shared/ipc-contract";
import {
  CARET_COLORS,
  getUserIdentity,
  normalizeName,
  saveUserIdentity,
} from "@/lib/user-identity";

const NAME_ERROR_TEXT = {
  empty: "Enter a name.",
  too_long: "Use 32 characters or fewer.",
  save: "Couldn't save your name. Try again.",
} as const;

/** The swatch names screen readers hear, in `CARET_COLORS` order. */
export const COLOR_NAMES: readonly string[] = [
  "Red",
  "Pink",
  "Purple",
  "Blue",
  "Teal",
  "Green",
  "Orange",
  "Brown",
];

export function IdentityRow({ bridge }: { bridge: TinydocyBridge }) {
  const [identity, setIdentity] = useState<IdentityValue | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<keyof typeof NAME_ERROR_TEXT | null>(null);
  const labelId = useId();
  const hintId = useId();
  const errorId = useId();
  const colorLabelId = useId();
  const saving = useRef(false);
  /** The latest change asked for while a save ran: saved right after it. */
  const queued = useRef<IdentityValue | null>(null);
  /** The stored identity, read by saves that finish after a re-render. */
  const current = useRef<IdentityValue | null>(null);
  if (current.current === null) current.current = identity;

  useEffect(() => {
    let live = true;
    void bridge.invoke("identity.get", {}).then((result) => {
      if (!live) return;
      const stored = result.ok ? result.value : null;
      const next = stored ?? getUserIdentity();
      current.current = next;
      setIdentity(next);
      setDraft(next.name);
    });
    return () => {
      live = false;
    };
  }, [bridge]);

  if (!identity) return null;

  const save = async (next: IdentityValue): Promise<void> => {
    if (saving.current) {
      // A colour picked while the name's blur-save runs is kept, not lost.
      queued.current = next;
      return;
    }
    const stored = current.current ?? identity;
    const checked = normalizeName(next.name);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    if (checked.name === stored.name && next.color === stored.color) {
      setDraft(stored.name);
      return;
    }
    saving.current = true;
    try {
      const result = await bridge.invoke("identity.set", {
        name: checked.name,
        color: next.color,
      });
      if (!result.ok) {
        setError("save");
        return;
      }
      saveUserIdentity(result.value);
      current.current = result.value;
      setIdentity(result.value);
      setDraft(result.value.name);
      setError(null);
    } finally {
      saving.current = false;
      const next = queued.current;
      queued.current = null;
      if (next) void save(next);
    }
  };

  /**
   * A swatch saves the colour with the name as typed, if that name is
   * valid. The swatch shows the choice at once (a controlled radio that
   * waited for main would snap back), and goes back if main refuses it.
   */
  const pickColor = (color: string) => {
    const before = identity;
    setIdentity({ ...identity, color });
    void save({
      name: normalizeName(draft).ok ? draft : identity.name,
      color,
    }).then(() => {
      // Still queued behind a running save: that save settles it.
      if (!queued.current && current.current?.color !== color)
        setIdentity(before);
    });
  };

  return (
    <div className="st-row">
      <label id={labelId} className="st-label" htmlFor={`${labelId}-input`}>
        Your name
      </label>
      <div className="st-control st-identity">
        <input
          id={`${labelId}-input`}
          className="st-input"
          value={draft}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${errorId} ${hintId}` : hintId}
          onChange={(event) => {
            setDraft(event.target.value);
            setError(null);
          }}
          onBlur={() => void save({ name: draft, color: identity.color })}
          onKeyDown={(event) => {
            if (event.key === "Enter")
              void save({ name: draft, color: identity.color });
            if (event.key === "Escape" && draft !== identity.name) {
              event.stopPropagation();
              setDraft(identity.name);
              setError(null);
            }
          }}
        />
        {error ? (
          <p id={errorId} role="alert" className="st-error">
            {NAME_ERROR_TEXT[error]}
          </p>
        ) : null}
        <div
          role="radiogroup"
          aria-labelledby={colorLabelId}
          className="st-swatches"
        >
          {CARET_COLORS.map((color, index) => (
            <label key={color} className="st-caret-swatch" style={{ color }}>
              <input
                type="radio"
                name={`${labelId}-color`}
                value={color}
                checked={identity.color === color}
                aria-label={COLOR_NAMES[index] ?? color}
                onChange={() => pickColor(color)}
              />
            </label>
          ))}
          <span id={colorLabelId} className="st-swatches-label">
            Your colour
          </span>
        </div>
      </div>
      <p id={hintId} className="st-hint">
        Shown to people you share documents with.
      </p>
    </div>
  );
}
