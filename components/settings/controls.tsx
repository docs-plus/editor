"use client";

/**
 * The Settings window's controls (P2.9b; preferences design §4.1, §4.7):
 * Switch, RadioGroup and Select on Base UI, plus the labelled row they sit
 * in. Every control has a visible label, and its hint is linked with
 * `aria-describedby`. Styled in `settings.css`, plain CSS like the library
 * and the Page popover, so the web stylesheet doesn't grow; the web
 * Settings dialog (W13) can move them to `components/ui` when it needs them.
 */
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Select } from "@base-ui/react/select";
import { Switch } from "@base-ui/react/switch";
import { type ReactNode, useId } from "react";

import { CheckIcon, ChevronDownIcon } from "@/lib/icons";

/** A row: the label above its control, or beside it (`inline`), the hint under. */
export function SettingRow({
  label,
  hint,
  inline = false,
  children,
}: {
  label: string;
  hint?: ReactNode;
  inline?: boolean;
  children: (ids: { labelId: string; hintId?: string }) => ReactNode;
}) {
  const labelId = useId();
  const hintId = useId();
  return (
    <div className="st-row" data-inline={inline ? "" : undefined}>
      <span id={labelId} className="st-label">
        {label}
      </span>
      <div className="st-control">
        {children({ labelId, hintId: hint ? hintId : undefined })}
      </div>
      {hint ? (
        <p id={hintId} className="st-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function SettingSwitch({
  labelId,
  hintId,
  checked,
  disabled,
  onChange,
}: {
  labelId: string;
  hintId?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Switch.Root
      className="st-switch"
      aria-labelledby={labelId}
      aria-describedby={hintId}
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => onChange(next)}
    >
      <Switch.Thumb className="st-switch-thumb" />
    </Switch.Root>
  );
}

export function SettingRadios<T extends string>({
  labelId,
  hintId,
  value,
  options,
  onChange,
}: {
  labelId: string;
  hintId?: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <RadioGroup
      className="st-radios"
      aria-labelledby={labelId}
      aria-describedby={hintId}
      value={value}
      onValueChange={(next) => onChange(next as T)}
    >
      {options.map(([id, text]) => (
        // A <label> around the radio names it and makes the text clickable.
        // biome-ignore lint/a11y/noLabelWithoutControl: Radio.Root renders the control inside
        <label key={id} className="st-radio">
          <Radio.Root value={id} className="st-radio-dot">
            <Radio.Indicator className="st-radio-indicator" />
          </Radio.Root>
          <span>{text}</span>
        </label>
      ))}
    </RadioGroup>
  );
}

export function SettingSelect<T extends string | number>({
  labelId,
  hintId,
  value,
  options,
  onChange,
}: {
  labelId: string;
  hintId?: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  const items = options.map(([id, text]) => ({ value: id, label: text }));
  return (
    <Select.Root
      items={items}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next as T);
      }}
    >
      <Select.Trigger
        className="st-select"
        aria-labelledby={labelId}
        aria-describedby={hintId}
      >
        <Select.Value />
        <Select.Icon className="st-select-icon">
          <ChevronDownIcon aria-hidden="true" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner className="st-select-positioner" sideOffset={4}>
          <Select.Popup className="st-select-popup">
            <Select.List>
              {items.map((item) => (
                <Select.Item
                  key={String(item.value)}
                  value={item.value}
                  className="st-select-item"
                >
                  <Select.ItemIndicator className="st-select-check">
                    <CheckIcon aria-hidden="true" />
                  </Select.ItemIndicator>
                  <Select.ItemText>{item.label}</Select.ItemText>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
