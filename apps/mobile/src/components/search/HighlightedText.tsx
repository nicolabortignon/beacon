import type { HighlightedText as Highlighted } from '@beacon/core';
import { Text, useTheme, type TextProps } from '@beacon/ui-native';
import type { TypeStyleName } from '@beacon/tokens';
import { Text as NativeText } from 'react-native';
import { highlightPieces } from '@/lib/search';

export interface HighlightedTextProps extends Omit<TextProps, 'children' | 'variant'> {
  text: Highlighted;
  variant?: TypeStyleName;
}

/**
 * Plain text from search with its matches marked: bold on a subtle yellow, as a highlighter pen
 * would. Always text, never markup. Screen readers read it whole (the row's label says it too).
 */
export function HighlightedText({ text, variant = 'bodySm', ...props }: HighlightedTextProps) {
  const theme = useTheme();
  // Bold (the styles used here are at most bold already), in the variant's own size and font.
  const marked = [theme.textStyle(variant, 700), { backgroundColor: theme.colors.noticeSubtleBackground }];
  return (
    <Text variant={variant} {...props}>
      {highlightPieces(text).map((piece) =>
        piece.highlighted ? (
          <NativeText key={piece.key} style={marked}>
            {piece.text}
          </NativeText>
        ) : (
          piece.text
        ),
      )}
    </Text>
  );
}
