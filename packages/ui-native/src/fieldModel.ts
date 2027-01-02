// Pure logic shared by the kit's fields (TextField, SearchField, RadioGroup, Picker): border colours,
// padding and help text, following S2's `Field.tsx` (no React Native runtime imports, so it can be
// unit-tested in Node).

import type { ColorPalette } from '@beacon/tokens';

export interface FieldState {
  readonly focused: boolean;
  /** A pointer is over the field (an iPad trackpad or mouse). */
  readonly hovered: boolean;
  readonly invalid: boolean;
  readonly disabled: boolean;
}

/**
 * S2's field border (`fieldGroupStyles`): gray-300, gray-400 under a pointer, gray-900 with focus;
 * invalid, negative, one step darker under a pointer or with focus; disabled, the disabled border.
 */
export function fieldBorderColor(c: ColorPalette, { focused, hovered, invalid, disabled }: FieldState): string {
  if (disabled) return c.disabledBorder;
  if (invalid) return focused || hovered ? c.negativeBorderFocus : c.negativeBorder;
  if (focused) return c.gray[900];
  if (hovered) return c.gray[400];
  return c.border;
}

export interface FieldPadding {
  readonly horizontal: number;
  readonly vertical: number;
}

/**
 * S2's field padding, worked out from the field's height (the platform's touch target here):
 * `edge-to-text` across, 3/8 of the height, and `centerPadding()` down, which centres one line of
 * text inside the border. A multiline field uses the same, so its first line sits where a
 * single-line field's text does.
 */
export function fieldPadding(height: number, lineHeight: number, borderWidth: number): FieldPadding {
  return {
    horizontal: (height * 3) / 8,
    vertical: Math.max(0, (height - 2 * borderWidth - lineHeight) / 2),
  };
}

export interface FieldHelp {
  readonly text: string;
  /** An error message: negative, with S2's alert icon before it. */
  readonly invalid: boolean;
}

/**
 * What a field shows under it, as S2's `HelpText`: the error message when there is one (and the
 * field is invalid), otherwise the description, otherwise nothing.
 */
export function fieldHelp(description: string | null | undefined, errorMessage: string | null | undefined): FieldHelp | null {
  if (errorMessage !== undefined && errorMessage !== null && errorMessage.trim() !== '') return { text: errorMessage, invalid: true };
  if (description !== undefined && description !== null && description.trim() !== '') return { text: description, invalid: false };
  return null;
}

/** S2's help text colour: `neutral-subdued`, negative for an error, the disabled colour when the field is disabled. */
export function fieldHelpColor(c: ColorPalette, { invalid, disabled }: { readonly invalid: boolean; readonly disabled: boolean }): string {
  if (disabled) return c.disabledContent;
  return invalid ? c.negativeContent : c.neutralSubduedContent;
}
