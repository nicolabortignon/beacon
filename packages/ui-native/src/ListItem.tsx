import { Children, Fragment, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { combinedLabel } from './componentModel';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import { Text } from './Text';
import { useTheme } from './theme';

export interface ListItemProps {
  title: string;
  /** Bold title, for names of people and things; regular for actions and settings. */
  strong?: boolean;
  /** Second line, subdued; wraps. */
  description?: string | null;
  /** Metadata lines in Geist Mono (times, addresses, counts). */
  meta?: readonly (string | null | undefined)[];
  /** An avatar or icon before the text. */
  leading?: ReactNode;
  /**
   * After the text, e.g. a badge. When the row has `onPress`, this must not be interactive; a row
   * without `onPress` can hold a button here, which stays separately reachable.
   */
  trailing?: ReactNode;
  /** Shows a chevron: pressing the row opens another screen. */
  chevron?: boolean;
  onPress?: () => void;
  /** Defaults to the visible text, in reading order. */
  accessibilityLabel?: string;
  /** What pressing does, e.g. "Opens their profile". */
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * A list row at least as tall as the platform's touch target; pressed rows turn grey. A pressable row
 * draws S2's focus ring just inside its edges with keyboard focus, as S2's list rows do.
 */
export function ListItem({
  title,
  strong = false,
  description,
  meta = [],
  leading,
  trailing,
  chevron = false,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  style,
}: ListItemProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  const metaLines = meta.filter((line): line is string => line !== null && line !== undefined && line !== '');
  const label = accessibilityLabel ?? combinedLabel([title, description, ...metaLines]);
  const rowStyle: ViewStyle = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[300],
    minHeight: theme.minTouchTarget,
    paddingVertical: spacing[200],
    paddingHorizontal: spacing[300],
  };

  const body = (
    <>
      {leading}
      <View style={{ flex: 1, gap: spacing[50] }}>
        <Text variant={strong ? 'titleSm' : 'ui'} style={{ color: strong ? colors.titleText : colors.neutralContent }}>
          {title}
        </Text>
        {description !== undefined && description !== null && description !== '' ? <Text tone="subdued">{description}</Text> : null}
        {metaLines.map((line, index) => (
          // Lines can repeat, so their position is the key.
          <Text key={index} variant="meta">
            {line}
          </Text>
        ))}
      </View>
    </>
  );

  if (onPress === undefined) {
    return (
      <View style={[rowStyle, style]}>
        <View accessible accessibilityLabel={label} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing[300] }}>
          {body}
        </View>
        {trailing}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      {...focusProps}
      style={({ pressed }) => [rowStyle, { backgroundColor: pressed ? colors.gray[200] : 'transparent' }, focusRingStyle(colors, focusVisible, 'inside'), style]}
    >
      {body}
      {trailing}
      {chevron ? <Glyph name="chevronRight" color={colors.neutralSubduedContent} /> : null}
    </Pressable>
  );
}

export interface ListGroupProps {
  /** Section heading, exposed to screen readers as a header. */
  title?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

/** Rows grouped on a raised layer, with hairline separators between them. */
export function ListGroup({ title, children, style }: ListGroupProps) {
  const { colors, spacing, cornerRadius } = useTheme();
  const rows = Children.toArray(children);
  return (
    <View style={[{ gap: spacing[100] }, style]}>
      {title !== undefined ? (
        <Text variant="titleSm" accessibilityRole="header">
          {title}
        </Text>
      ) : null}
      <View style={{ backgroundColor: colors.backgroundLayer1, borderRadius: cornerRadius.large, borderCurve: 'continuous', overflow: 'hidden' }}>
        {rows.map((row, index) => (
          // Children.toArray has already given each row a key.
          <Fragment key={(row as { key?: string | null }).key ?? index}>
            {index > 0 ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.gray[300], marginLeft: spacing[300] }} /> : null}
            {row}
          </Fragment>
        ))}
      </View>
    </View>
  );
}
