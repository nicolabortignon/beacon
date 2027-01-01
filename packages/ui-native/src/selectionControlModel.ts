// Pure Checkbox, Radio and Switch logic (no React Native runtime imports, so it can be unit-tested in Node).

import { borderWidth, radioSelectionIndicator, type ColorPalette } from '@beacon/tokens';

export interface SelectionState {
  readonly checked: boolean;
  readonly disabled: boolean;
  /** In a group with an error (S2's `isInvalid`); only radios show it so far. */
  readonly invalid?: boolean;
}

export interface CheckboxColors {
  readonly border: string;
  readonly fill: string;
  readonly tick: string;
}

/**
 * Spectrum 2's checkbox: an outlined square in the strong border colour; checked, it fills with the
 * neutral colour (selection is neutral, never the accent) around a tick in the background colour.
 * Disabled, it takes the disabled colour.
 */
export function checkboxColors(c: ColorPalette, { checked, disabled }: SelectionState): CheckboxColors {
  const color = disabled ? c.disabledContent : checked ? c.neutralContent : c.borderStrong;
  return checked ? { border: color, fill: color, tick: c.backgroundBase } : { border: color, fill: 'transparent', tick: 'transparent' };
}

export interface RadioAppearance {
  readonly borderColor: string;
  readonly borderWidth: number;
}

/**
 * Spectrum 2's radio, `size` across: a thin ring; checked, the ring thickens in the neutral colour
 * until only the selection dot is left inside it. In an invalid group the ring is negative, checked
 * or not, as in S2; disabled wins over both.
 */
export function radioAppearance(c: ColorPalette, size: number, { checked, disabled, invalid = false }: SelectionState): RadioAppearance {
  let borderColor = checked ? c.neutralContent : c.borderStrong;
  if (invalid) borderColor = c.negativeBorder;
  if (disabled) borderColor = c.disabledContent;
  return {
    borderColor,
    borderWidth: checked ? (size - radioSelectionIndicator) / 2 : borderWidth[200],
  };
}

export interface SwitchColors {
  readonly trackOn: string;
  readonly trackOff: string;
  readonly thumb: string;
}

/**
 * Colours for the platform's own switch: a neutral track when on (never the accent), a white thumb.
 *
 * Off, Spectrum 2's web Switch is a gray-25 track inside a 2px gray-800 border, with a gray-800
 * handle. A platform switch can fill its track but not outline it, and a gray-800 fill would look
 * the same as on. So the off track is filled with Spectrum's `neutral-visual-color`, the alias for
 * neutral shapes that aren't text: at least 3:1 against the page, raised layers and trays in both
 * themes (WCAG 1.4.11), where the old gray-300 was about 1.4:1, and lighter than the on track.
 */
export function switchColors(c: ColorPalette, { disabled }: { readonly disabled: boolean }): SwitchColors {
  if (disabled) return { trackOn: c.disabledContent, trackOff: c.disabledBackground, thumb: c.staticWhite };
  return { trackOn: c.neutralContent, trackOff: c.neutralVisual, thumb: c.staticWhite };
}
