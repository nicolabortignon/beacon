export {
  baseHeight,
  borderWidth,
  colors,
  controlSize,
  cornerRadius,
  focusRing,
  fontSize,
  fontWeight,
  initialsColors,
  initialsHues,
  lineHeight,
  lineHeightMultiplier,
  opacity,
  radioSelectionIndicator,
  shadows,
  spacing,
  spectrumTokensVersion,
  switchControlWidth,
  type ColorPalette,
  type GrayStep,
  type InitialsColor,
  type InitialsHue,
  type ShadowLayer,
  type ShadowName,
} from './generated/spectrum';

export { initialsHueFor } from './initials';

export {
  TYPE_WEIGHTS,
  fontFamilies,
  typeRamp,
  typeRules,
  type FontRole,
  type TypeRamp,
  type TypeScale,
  type TypeStyle,
  type TypeStyleName,
  type TypeWeight,
} from './typography';

export type ColorScheme = 'light' | 'dark';
export type ColorRole = Exclude<keyof import('./generated/spectrum').ColorPalette, 'gray'>;
export type SpacingStep = keyof typeof import('./generated/spectrum').spacing;
