// Pure Picker logic (no React Native runtime imports, so it can be unit-tested in Node): what the
// field shows and says, its colours, and the options its tray lists. Follows S2's `Picker.tsx` in
// @react-spectrum/s2 1.9.0.

import type { ColorPalette } from '@beacon/tokens';
import { combinedLabel, type IconRenderer } from './componentModel';
import { fieldHelp, type FieldHelp } from './fieldModel';
import type { ActionSheetAction } from './trayModel';

export interface PickerItem<K extends string> {
  /** Unique within the picker; `selectedKey` and `onSelectionChange` use it. */
  id: K;
  /** The option's name, in sentence case, e.g. "Engineering" or "All departments". */
  label: string;
  /**
   * What the field shows once this option is chosen, when the list's label is too long for it: "All"
   * for "All departments" (a Beacon addition; S2's field repeats the item). The field's accessible
   * name uses it too, after the picker's label: "Department, All".
   */
  shortLabel?: string;
  /** A line under the label in the list, in Geist Mono, e.g. "12 people". The field shows only the label. */
  description?: string;
  /** An icon before the label, in the list and in the field once chosen (S2's `Icon` slot). */
  icon?: IconRenderer;
}

/** S2's placeholder when nothing is chosen (`picker.placeholder`). */
export const PICKER_PLACEHOLDER = 'Select…';

/** What the field's button does, read after its name. */
export const PICKER_HINT = 'Opens a list of options';

/** S2's necessity indicator, as screen readers hear it (`label.(required)`). */
export const REQUIRED_LABEL = '(required)';

/** The chosen item, or null when nothing is chosen or the key matches no item. */
export function pickerSelectedItem<K extends string>(items: readonly PickerItem<K>[], selectedKey: K | null | undefined): PickerItem<K> | null {
  if (selectedKey === null || selectedKey === undefined) return null;
  return items.find((item) => item.id === selectedKey) ?? null;
}

export interface PickerValue {
  /** The chosen item's label, or the placeholder. */
  readonly text: string;
  readonly isPlaceholder: boolean;
}

/** What the field shows: the chosen item's short label or label, or the placeholder ("Select…" unless given). */
export function pickerValue<K extends string>(items: readonly PickerItem<K>[], selectedKey: K | null | undefined, placeholder?: string): PickerValue {
  const selected = pickerSelectedItem(items, selectedKey);
  if (selected !== null) {
    const short = selected.shortLabel?.trim() ?? '';
    return { text: short !== '' ? short : selected.label, isPlaceholder: false };
  }
  const text = placeholder !== undefined && placeholder.trim() !== '' ? placeholder : PICKER_PLACEHOLDER;
  return { text, isPlaceholder: true };
}

export interface PickerFieldState {
  readonly description?: string | null;
  readonly errorMessage?: string | null;
  /** S2's `isInvalid`. Left out, the field is invalid whenever it has an error message, as the kit's other fields are. */
  readonly isInvalid?: boolean;
}

export interface PickerFieldHelp {
  readonly invalid: boolean;
  /** What shows under the field: the error message while invalid, otherwise the description. */
  readonly help: FieldHelp | null;
}

/**
 * Whether the field is invalid, and its help text. As S2's `HelpText`, an invalid field shows its
 * error message (or its description, if it has no message) and a valid one its description. With
 * `isInvalid` left out, an error message makes the field invalid, as the kit's text fields do.
 */
export function pickerFieldHelp({ description, errorMessage, isInvalid }: PickerFieldState): PickerFieldHelp {
  const hasError = errorMessage !== undefined && errorMessage !== null && errorMessage.trim() !== '';
  const invalid = isInvalid ?? hasError;
  return { invalid, help: fieldHelp(description, invalid ? errorMessage : undefined) };
}

/**
 * The field button's name: its label, "(required)" when it's required (S2 puts the necessity
 * indicator in the picker's name), then the value, so "Department, Engineering" is read as one.
 */
export function pickerAccessibilityLabel({ label, isRequired = false, value }: { readonly label: string; readonly isRequired?: boolean; readonly value: string }): string {
  return combinedLabel([isRequired ? `${label} ${REQUIRED_LABEL}` : label, value]);
}

/**
 * The field button's hint: what it does, then the help under the field (the description or the
 * error), joined as sentences: "Opens a list of options. Choose a department."
 */
export function pickerAccessibilityHint(help: FieldHelp | null): string {
  return joinSentences([PICKER_HINT, help?.text]);
}

/** Joins phrases into sentences, adding a full stop where one doesn't end with punctuation. */
export function joinSentences(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((part) => part?.trim() ?? '')
    .filter((part) => part !== '')
    .map((part, index, all) => (index < all.length - 1 && !/[.!?…]$/.test(part) ? `${part}.` : part))
    .join(' ');
}

/**
 * The key to report when an option is chosen, or null when it's the one already chosen: S2's picker
 * doesn't call `onSelectionChange` when the selection stays the same.
 */
export function pickerChoice<K extends string>(selectedKey: K | null | undefined, chosen: K): K | null {
  return chosen === selectedKey ? null : chosen;
}

/**
 * The picker's options as action sheet rows: each says whether it's the chosen one (a checkmark, and
 * a selected radio button for screen readers), with its description and icon. Choosing one reports
 * it once the tray has gone, unless it was already chosen.
 */
export function pickerActions<K extends string>(
  items: readonly PickerItem<K>[],
  selectedKey: K | null | undefined,
  onSelectionChange: (key: K) => void,
): ActionSheetAction[] {
  return items.map((item) => ({
    key: item.id,
    label: item.label,
    description: item.description,
    icon: item.icon,
    isSelected: item.id === selectedKey,
    onPress: () => {
      const key = pickerChoice(selectedKey, item.id);
      if (key !== null) onSelectionChange(key);
    },
  }));
}

export interface PickerTriggerState {
  readonly pressed: boolean;
  /** The tray is open. */
  readonly open: boolean;
  readonly invalid: boolean;
  readonly disabled: boolean;
}

export interface PickerTriggerColors {
  readonly background: string;
  /** The 2px border: negative while invalid, otherwise transparent (it keeps its width, so nothing moves). */
  readonly border: string;
  /** The value, the placeholder, the chosen item's icon and the chevron. */
  readonly content: string;
}

/**
 * S2's picker button (`inputButton`): a gray-100 fill with no border, gray-200 while pressed or open;
 * neutral text (the placeholder too: S2 doesn't set it apart); invalid, a 2px negative border, darker
 * while pressed; disabled, the disabled fill and text and no invalid border, as S2 hides it.
 */
export function pickerTriggerColors(c: ColorPalette, { pressed, open, invalid, disabled }: PickerTriggerState): PickerTriggerColors {
  if (disabled) return { background: c.disabledBackground, border: 'transparent', content: c.disabledContent };
  const active = pressed || open;
  return {
    background: active ? c.gray[200] : c.gray[100],
    border: invalid ? (active ? c.negativeBorderFocus : c.negativeBorder) : 'transparent',
    content: c.neutralContent,
  };
}

/** S2's alert icon in an invalid field, beside the chevron; a disabled field doesn't show it. */
export function pickerShowsErrorIcon({ invalid, disabled }: { readonly invalid: boolean; readonly disabled: boolean }): boolean {
  return invalid && !disabled;
}
