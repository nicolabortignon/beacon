// Pure Button styling (no React Native runtime imports, so it can be unit-tested in Node).

import type { ColorPalette } from '@beacon/tokens';

export type ButtonVariant = 'accent' | 'primary' | 'secondary' | 'negative';
export type ButtonFillStyle = 'fill' | 'outline';

export interface ButtonColors {
  readonly background: string;
  readonly border: string;
  readonly label: string;
}

export interface ButtonState {
  readonly pressed: boolean;
  readonly disabled: boolean;
}

/** Spectrum 2 button colours: pressed moves one step along the ramp; disabled overrides everything. */
export function buttonColors(c: ColorPalette, variant: ButtonVariant, fillStyle: ButtonFillStyle, state: ButtonState): ButtonColors {
  const { pressed, disabled } = state;
  if (disabled) {
    return fillStyle === 'fill'
      ? { background: c.disabledBackground, border: c.disabledBackground, label: c.disabledContent }
      : { background: 'transparent', border: c.disabledBorder, label: c.disabledContent };
  }
  if (fillStyle === 'fill') {
    switch (variant) {
      case 'accent': {
        const background = pressed ? c.accentBackgroundDown : c.accentBackground;
        return { background, border: background, label: c.staticWhite };
      }
      case 'negative': {
        const background = pressed ? c.negativeBackgroundDown : c.negativeBackground;
        return { background, border: background, label: c.staticWhite };
      }
      case 'primary': {
        const background = pressed ? c.neutralBackgroundDown : c.neutralBackground;
        return { background, border: background, label: c.gray[25] };
      }
      case 'secondary': {
        const background = pressed ? c.gray[200] : c.gray[100];
        return { background, border: background, label: c.neutralContent };
      }
    }
  }
  switch (variant) {
    case 'accent':
      return { background: pressed ? c.accentSubtleBackground : 'transparent', border: c.accentBackground, label: c.accentContent };
    case 'negative':
      return { background: pressed ? c.negativeSubtleBackground : 'transparent', border: c.negativeBackground, label: c.negativeContent };
    case 'primary':
      return { background: pressed ? c.gray[100] : 'transparent', border: pressed ? c.neutralBackgroundDown : c.neutralBackground, label: c.neutralContent };
    case 'secondary':
      return { background: pressed ? c.gray[100] : 'transparent', border: pressed ? c.gray[400] : c.border, label: c.neutralContent };
  }
}

/**
 * Spectrum's "pressed-in" effect: the button moves 2px away from the viewer, seen through
 * `perspective(max(height, width / 3, 24px))`, expressed as a scale factor.
 */
export function pressInScale(size: { readonly width: number; readonly height: number } | null): number {
  if (size === null) return 0.97;
  const depth = Math.max(size.height, size.width / 3, 24);
  return depth / (depth + 2);
}
