// Pure Checkbox, Radio and Switch logic (no React Native runtime imports, so it can be unit-tested in Node).

import { borderWidth, radioSelectionIndicator, type ColorPalette } from '@beacon/tokens';

export interface SelectionState {
  readonly checked: boolean;
  readonly disabled: boolean;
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
 * until only the selection dot is left inside it.
 */
export function radioAppearance(c: ColorPalette, size: number, { checked, disabled }: SelectionState): RadioAppearance {
  return {
    borderColor: disabled ? c.disabledContent : checked ? c.neutralContent : c.borderStrong,
    borderWidth: checked ? (size - radioSelectionIndicator) / 2 : borderWidth[200],
  };
}

export interface SwitchColors {
  readonly trackOn: string;
  readonly trackOff: string;
  readonly thumb: string;
}

/** Colours for the platform's own switch: a neutral track when on (never the accent), grey when off, a white thumb. */
export function switchColors(c: ColorPalette, { disabled }: { readonly disabled: boolean }): SwitchColors {
  if (disabled) return { trackOn: c.disabledContent, trackOff: c.disabledBackground, thumb: c.staticWhite };
  return { trackOn: c.neutralContent, trackOff: c.gray[300], thumb: c.staticWhite };
}
