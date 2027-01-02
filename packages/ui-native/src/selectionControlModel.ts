// Pure Checkbox, Radio, Switch and SwitchRow logic (no React Native runtime imports, so it can be
// unit-tested in Node).

import { borderWidth, controlSize, radioSelectionIndicator, switchControlWidth, type ColorPalette } from '@beacon/tokens';
import { combinedLabel } from './componentModel';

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

/** The kinds of selection row: `Checkbox`, `Radio` and `SwitchRow`. */
export type ChoiceRole = 'checkbox' | 'radio' | 'switch';

export interface ChoiceAccessibilityInput {
  readonly label: string;
  readonly description?: string;
  readonly accessibilityHint?: string;
  readonly checked: boolean;
  readonly disabled: boolean;
}

export interface ChoiceAccessibility {
  readonly accessibilityRole: ChoiceRole;
  readonly accessibilityLabel: string;
  readonly accessibilityHint: string | undefined;
  readonly accessibilityState: { readonly checked: boolean; readonly disabled: boolean };
}

/**
 * What screen readers get for a selection row, which is one element: its role, the visible label as
 * its name, the description (then any extra hint) as its hint, and whether it's on and enabled. The
 * control drawn inside the row isn't a second element.
 */
export function choiceAccessibility(role: ChoiceRole, { label, description, accessibilityHint, checked, disabled }: ChoiceAccessibilityInput): ChoiceAccessibility {
  const hint = combinedLabel([description, accessibilityHint]);
  return {
    accessibilityRole: role,
    accessibilityLabel: label,
    accessibilityHint: hint === '' ? undefined : hint,
    accessibilityState: { checked, disabled },
  };
}

export interface S2SwitchColors {
  readonly track: string;
  readonly trackBorder: string;
  readonly handle: string;
}

/**
 * Spectrum 2's own switch, which `SwitchRow` draws. Off: a gray-25 track inside a 2px gray-800
 * border, with a handle in the neutral colour, so the off state doesn't depend on a pale fill (WCAG
 * 1.4.11). On: the track fills with the neutral colour (never the accent), its border goes, and the
 * handle turns gray-25. Disabled, gray-400 takes the place of the neutral colour and the border.
 */
export function s2SwitchColors(c: ColorPalette, { selected, disabled }: { readonly selected: boolean; readonly disabled: boolean }): S2SwitchColors {
  if (selected) {
    const fill = disabled ? c.gray[400] : c.neutralBackground;
    // S2 makes the border transparent; the fill's own colour looks the same and needs no layering.
    return { track: fill, trackBorder: fill, handle: c.gray[25] };
  }
  const line = disabled ? c.gray[400] : c.gray[800];
  return { track: c.gray[25], trackBorder: line, handle: disabled ? c.gray[400] : c.neutralBackground };
}

export interface SwitchGeometry {
  readonly trackWidth: number;
  readonly trackHeight: number;
  readonly borderWidth: number;
  /** The handle's box, as tall as the inside of the track; it's drawn scaled down from this. */
  readonly handleSize: number;
  /** Off, the handle is 8px smaller than the track. */
  readonly offScale: number;
  /** On, it grows to 6px smaller than the track. */
  readonly onScale: number;
  /** How far the handle moves from off to on. */
  readonly travel: number;
}

/** S2's switch geometry for a track of this size (S2's `Switch.tsx`: the track, the handle and its transform). */
export function switchGeometry(trackWidth: number, trackHeight: number, trackBorderWidth: number): SwitchGeometry {
  const handleSize = trackHeight - 2 * trackBorderWidth;
  return {
    trackWidth,
    trackHeight,
    borderWidth: trackBorderWidth,
    handleSize,
    offScale: (trackHeight - 8) / handleSize,
    onScale: (trackHeight - 6) / handleSize,
    travel: trackWidth - handleSize - 2 * trackBorderWidth,
  };
}

/** S2's medium switch at the large (touch) scale: a 34 × 20 track with a 2px border. */
export const SWITCH_GEOMETRY: SwitchGeometry = Object.freeze(switchGeometry(switchControlWidth.mobile.medium, controlSize.mobile.medium, borderWidth[200]));

export interface SwitchHandleTransform {
  readonly translateX: number;
  readonly scale: number;
}

/**
 * The handle's transform at `progress` from off (0) to on (1). It moves toward the end of the track:
 * right, or left in a right-to-left layout, where the track starts at the right (React Native flips
 * the layout but not transforms).
 */
export function switchHandleTransform(g: SwitchGeometry, progress: number, rtl: boolean): SwitchHandleTransform {
  const distance = progress * g.travel;
  return {
    // `0 - distance` rather than `-distance`, so off is 0 and not -0.
    translateX: rtl ? 0 - distance : distance,
    scale: g.offScale + (g.onScale - g.offScale) * progress,
  };
}
