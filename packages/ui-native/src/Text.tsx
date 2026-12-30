import type { ColorPalette, TypeStyleName } from '@beacon/tokens';
import { Text as NativeText, type TextProps as NativeTextProps } from 'react-native';
import { useTheme } from './theme';

export type TextTone = 'default' | 'subdued' | 'accent' | 'negative' | 'positive' | 'disabled';

export interface TextProps extends NativeTextProps {
  /**
   * A style from Beacon's type ramp. On mobile, everyday text (posts, chat, descriptions) uses
   * `bodySm` (17px, the default); `meta` (Geist Mono 12) and `metaSmall` (Geist Mono 11) are for
   * timestamps, counts, helper text and values.
   */
  variant?: TypeStyleName;
  tone?: TextTone;
}

function defaultColor(variant: TypeStyleName, colors: ColorPalette): string {
  if (variant.startsWith('heading')) return colors.headingText;
  if (variant.startsWith('title')) return colors.titleText;
  if (variant === 'code') return colors.codeText;
  if (variant === 'detail' || variant.startsWith('meta')) return colors.detailText;
  return colors.bodyText;
}

const TONES: Record<Exclude<TextTone, 'default'>, keyof ColorPalette> = {
  subdued: 'neutralSubduedContent',
  accent: 'accentContent',
  negative: 'negativeContent',
  positive: 'positiveContent',
  disabled: 'disabledContent',
};

/** Text set in Beacon's type ramp and colours. Headings are exposed to screen readers as headers. */
export function Text({ variant = 'bodySm', tone = 'default', style, accessibilityRole, ...props }: TextProps) {
  const theme = useTheme();
  const color = tone === 'default' ? defaultColor(variant, theme.colors) : (theme.colors[TONES[tone]] as string);
  return (
    <NativeText
      accessibilityRole={accessibilityRole ?? (variant.startsWith('heading') ? 'header' : undefined)}
      style={[theme.textStyle(variant), { color }, style]}
      {...props}
    />
  );
}
