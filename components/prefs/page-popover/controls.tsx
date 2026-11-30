"use client";

import { useId } from "react";

/*
 * The page panel's segmented control and switch (preferences design §4.7),
 * on native inputs: the browser gives a radio group its arrow keys (move
 * and choose, applied at once) and one Tab stop, and a checkbox its Space,
 * with no script, which keeps the popover's chunk small (§5.14). Styled in
 * `page-popover.scss`.
 */

/**
 * A segmented control: a `radiogroup` of visually hidden native radios,
 * each in its label. `null` selects nothing, as in `classic`.
 */
export function Segmented<T extends string>({
  labelledBy,
  describedBy,
  value,
  options,
  onChange,
}: {
  labelledBy: string;
  describedBy?: string;
  value: T | null;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      className="page-segmented"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
    >
      {options.map(([id, text]) => (
        <label key={id} className="page-segment">
          <input
            type="radio"
            name={name}
            value={id}
            checked={value === id}
            onChange={() => onChange(id)}
          />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}

/**
 * A switch (`role="switch"` on a native checkbox), named by its row. Its
 * state is the native `checked`, so it carries no `aria-checked` (Biome's
 * `useAriaPropsForRole` is off for this file in `biome.json`).
 */
export function PageSwitch({
  labelledBy,
  describedBy,
  checked,
  onChange,
}: {
  labelledBy: string;
  describedBy?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      className="page-switch"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}
