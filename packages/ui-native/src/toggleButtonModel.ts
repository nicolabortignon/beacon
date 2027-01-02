// Pure ToggleButton logic (no React Native runtime imports, so it can be unit-tested in Node).

import type { ColorPalette } from '@beacon/tokens';

export interface ToggleButtonState {
  readonly selected: boolean;
  readonly pressed: boolean;
  readonly disabled: boolean;
  /** No fill until it's selected or pressed (S2's `isQuiet`). */
  readonly quiet?: boolean;
}

export interface ToggleButtonColors {
  readonly background: string;
  readonly label: string;
}

/**
 * Spectrum 2 toggle button colours (`ToggleButton.tsx` in @react-spectrum/s2 1.9.0): selected is the
 * neutral fill with light text, never the accent (selection is grey); unselected is gray-100 (none
 * when quiet) with neutral text. Pressing moves the fill one step along its ramp; disabled overrides
 * everything, and a quiet one stays unfilled.
 */
export function toggleButtonColors(c: ColorPalette, { selected, pressed, disabled, quiet = false }: ToggleButtonState): ToggleButtonColors {
  if (disabled) return { background: quiet && !selected ? 'transparent' : c.disabledBackground, label: c.disabledContent };
  if (selected) return { background: pressed ? c.neutralBackgroundDown : c.neutralBackground, label: c.gray[25] };
  if (pressed) return { background: c.gray[200], label: c.neutralContent };
  return { background: quiet ? 'transparent' : c.gray[100], label: c.neutralContent };
}

/**
 * The room above and below a button drawn `height` tall, each, so what can be pressed is still the
 * platform's touch target (44pt, 48dp): S2's small toggle button is smaller than that.
 */
export function toggleButtonPadding({ height, minTouchTarget }: { readonly height: number; readonly minTouchTarget: number }): number {
  return Math.max(0, (minTouchTarget - height) / 2);
}

/**
 * What screen readers are told: a toggle button, on (`checked`) or off, as S2's `aria-pressed` says
 * on the web. VoiceOver and TalkBack read the label, then the role and the state.
 */
export function toggleButtonAccessibility({ selected, disabled }: { readonly selected: boolean; readonly disabled: boolean }): {
  readonly role: 'togglebutton';
  readonly state: { readonly checked: boolean; readonly disabled: boolean };
} {
  return { role: 'togglebutton', state: { checked: selected, disabled } };
}

/** An accessibility action a toggle button offers: `activate` toggles it, `longpress` is its long press, with its name. */
export interface ToggleButtonAction {
  readonly name: 'activate' | 'longpress';
  readonly label?: string;
}

export interface ToggleButtonBehaviour {
  /** Whether the pressable itself is off: only when it can do nothing at all (disabled, with no long press). */
  readonly pressDisabled: boolean;
  /** Whether a press toggles it. */
  readonly toggles: boolean;
  /** Its accessibility actions, when it has a long press to offer (named `longPressLabel`); undefined otherwise. */
  readonly actions: readonly ToggleButtonAction[] | undefined;
}

/**
 * What a toggle button does. Enabled, a press (or a screen reader's activate) toggles it. Disabled,
 * it never toggles, but its long press stays reachable by touch and, by name, by screen readers
 * (chat's "Show who reacted" on a reaction the reader can't change): its state still says disabled.
 * With no long press, a disabled button is off altogether.
 */
export function toggleButtonBehaviour({ disabled, longPressLabel }: { readonly disabled: boolean; readonly longPressLabel: string | null }): ToggleButtonBehaviour {
  const longPress: ToggleButtonAction | null = longPressLabel === null ? null : { name: 'longpress', label: longPressLabel };
  return {
    pressDisabled: disabled && longPress === null,
    toggles: !disabled,
    actions: longPress === null ? undefined : disabled ? [longPress] : [{ name: 'activate' }, longPress],
  };
}

/** What a screen reader's action does: `toggle` on activate while enabled, the long press either way, nothing otherwise. */
export function toggleButtonActionResult(actionName: string, { disabled }: { readonly disabled: boolean }): 'toggle' | 'longpress' | null {
  if (actionName === 'activate') return disabled ? null : 'toggle';
  return actionName === 'longpress' ? 'longpress' : null;
}
