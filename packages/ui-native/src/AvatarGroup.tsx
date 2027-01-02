import { Text as NativeText, View, type StyleProp, type ViewStyle } from 'react-native';
import { Avatar } from './Avatar';
import {
  OVERFLOW_LABEL_GAP,
  avatarGroupContents,
  avatarGroupItemOffset,
  avatarGroupLabel,
  avatarRing,
  overflowLabel,
  overflowLabelFont,
  type AvatarGroupBackground,
  type AvatarGroupPerson,
  type AvatarGroupSize,
} from './avatarGroupModel';
import { useTheme } from './theme';

/*
 * AvatarGroup: Spectrum 2's `AvatarGroup` (S2 1.9.0 `AvatarGroup.tsx`), for a few related people
 * together: a group chat's members, and later who has seen a message.
 *
 * - S2 gap: S2's AvatarGroup is a web component around S2 `Avatar`s, which draw photos only. This
 *   one stacks the kit's `Avatar` (initials on each person's colour, until photos come with audit
 *   item 8) and adds what S2 leaves to the caller: `max`, which turns the rest into the "+N" label,
 *   and the accessible name, built from the people unless `label` is given.
 * - What it composes: the kit's `Avatar`, a View row, and a Text for "+N".
 * - Tokens: S2's sizes (16 to 40, default 24); a quarter-size overlap; each avatar outlined
 *   `border-width-100` in the container's background colour (`background`, the page's by default),
 *   as S2's `isOverBackground`; "+N" `spacing-100` after the avatars, at S2's size for the group
 *   with Beacon's type rules (Geist Mono 12 up to size 20, Switzer 14 to 22 from 24). Avatars below
 *   28 show one initial (`initialsForSize`); a name without Latin letters shows the generic person
 *   at every size (`avatarInitials`).
 * - Behaviour: one element, named "Ada, Ben and 3 others" (or `label`), with S2's `group` role; the
 *   avatars and "+N" are hidden from screen readers. `decorative` hides the whole group, for a row
 *   whose own name already says who's in it. Right to left, the stack starts at the right and
 *   overlaps the other way.
 * - Exit: a native S2 AvatarGroup, if React Spectrum ever has one.
 */

export interface AvatarGroupProps {
  /** Everyone in the group, in order; the first ones show. */
  people: readonly AvatarGroupPerson[];
  /** Each avatar's diameter, from S2's sizes. */
  size?: AvatarGroupSize;
  /** Show at most this many avatars; the rest becomes "+N" after them. Everyone shows without it. */
  max?: number;
  /** The group's accessible name. Defaults to first names: "Ada, Ben and 3 others". */
  label?: string;
  /** What the group sits on, for the ring round each avatar. The page's background by default. */
  background?: AvatarGroupBackground;
  /** Hide it from screen readers, when the row it's in already names the people. */
  decorative?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function AvatarGroup({ people, size = 24, max, label, background = 'base', decorative = false, style }: AvatarGroupProps) {
  const theme = useTheme();
  const { colors } = theme;
  const { visible, overflow } = avatarGroupContents(people, max);
  const count = overflowLabel(overflow);
  const font = overflowLabelFont(size);
  const ring = avatarRing(colors, background);
  if (visible.length === 0) return null;
  return (
    <View
      accessible={!decorative}
      role={decorative ? undefined : 'group'}
      accessibilityLabel={decorative ? undefined : (label ?? avatarGroupLabel(people))}
      accessibilityElementsHidden={decorative}
      importantForAccessibility={decorative ? 'no-hide-descendants' : 'yes'}
      style={[{ flexDirection: 'row', alignItems: 'center' }, style]}
    >
      {visible.map((person, index) => (
        <Avatar key={person.id} name={person.name} id={person.id} size={size} style={[avatarGroupItemOffset(index, size), ring]} />
      ))}
      {count !== null ? (
        <NativeText
          // The group's name already says how many others there are.
          accessibilityElementsHidden
          importantForAccessibility="no"
          numberOfLines={1}
          style={[
            font.variant === 'meta' ? theme.textStyle('meta') : [theme.textStyle('ui'), { fontSize: font.fontSize, lineHeight: undefined }],
            { marginStart: OVERFLOW_LABEL_GAP, color: colors.neutralContent },
          ]}
        >
          {count}
        </NativeText>
      ) : null}
    </View>
  );
}
