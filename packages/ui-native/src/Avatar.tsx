import { Image } from 'expo-image';
import { useState } from 'react';
import { Text as NativeText, View, type StyleProp, type ViewStyle } from 'react-native';
import { avatarPhoto, avatarPhotoStyle, presenceDot, type AvatarBackground, type AvatarPhoto } from './avatarModel';
import { avatarColors, avatarFontSize, avatarGlyphSize, avatarInitials } from './componentModel';
import { Glyph } from './Glyph';
import { useTheme } from './theme';

export interface AvatarProps {
  /** The person's name; the avatar shows its initials (a generic person when it has no Latin letters). */
  name: string;
  /** Their account ID, which picks the circle's colour from the Spectrum 2 palette. Grey without. */
  id?: string;
  /**
   * Their photo, drawn over the initials once it has loaded: the address of the variant for this
   * size and the headers to send (the app's `PersonAvatar` builds it). The initials show without one,
   * while it loads, and if it fails.
   */
  photo?: AvatarPhoto | null;
  /** Diameter in points. */
  size?: number;
  /**
   * They're active in Beacon right now (Betelgeuse): a small dot at the bottom right, in the positive
   * colour. Decorative like the rest of the avatar: say it in words too, in the row's or header's label
   * (`presenceLabel`: "Ada Lovelace, active now") or as visible text ("Active now").
   */
  isActive?: boolean;
  /** What the avatar sits on, for the ring round the presence dot. The page's background by default. */
  background?: AvatarBackground;
  style?: StyleProp<ViewStyle>;
}

/*
 * Avatar: Spectrum 2's `Avatar` (S2 1.9.0 `Avatar.tsx`) with Beacon's initials as its fallback.
 *
 * - S2 gap: S2's Avatar is a web component that draws only an image, with no fallback when there's
 *   none or it fails (playbook §4.6). This one draws the person's initials in their own colour (or a
 *   generic person for a name without Latin letters, as Spectrum's avatar guidance asks), and their
 *   photo over them when there is one.
 * - What it composes: a View circle, a Text or the kit's person Glyph, and expo-image's `Image`.
 * - Tokens: the initials' Spectrum hues (`initialsColors`, the same as the web's), Switzer bold at 40%
 *   of the size with a 14px floor, one initial below 28 (componentModel.ts).
 * - Behaviour: the photo loads with the app's headers, is kept in memory and on disk (a new photo is
 *   a new address, so it's never stale; the caches are emptied at sign-out), and appears without a
 *   fade. The initials show while it loads, and again if it fails (a replaced or removed photo is a
 *   404). Decorative: hidden from screen readers with everything in it, because the name is always
 *   shown next to it.
 * - Exit: a native S2 Avatar, if React Spectrum ever has one, with a fallback of its own.
 *
 * Presence (Betelgeuse), composed: with `isActive`, a dot at the bottom right.
 * - S2 gap: S2 1.9.0 has no presence slot. Considered: `StatusLight` (needs a visible label beside
 *   content, not on an avatar; used where the words fit, as "Active now" in a thread's header),
 *   `Badge` (a text pill), `NotificationBadge` (numbers, or a dot for "something new", not a state),
 *   and `Avatar`/`AvatarGroup` (no status slot).
 * - What it composes: a View circle over the avatar.
 * - Tokens: S2's positive visual colour (as a positive status light's dot), 8 to 14 points across
 *   (S2's status dot sizes) with a `borderWidth[200]` ring in the background it sits on
 *   (`presenceDot`).
 * - Behaviour: hidden from screen readers with the rest, and never the only place the state is given:
 *   callers say "active now" in the label of the row or header it's in (`presenceLabel`), or show
 *   "Active now". It appears and goes without motion.
 * - Exit: an S2 avatar with a status slot.
 */
export function Avatar({ name, id, photo, size = 40, isActive = false, background: surface = 'base', style }: AvatarProps) {
  const theme = useTheme();
  const letters = avatarInitials(name, size);
  const { background, content } = avatarColors(theme.colors, theme.colorScheme, letters === null ? undefined : id);
  // The photo that failed to load, so the initials stay; a new photo has a new address and is tried.
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const shown = avatarPhoto(photo, failedUri);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: background,
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}
    >
      {letters === null ? (
        <Glyph name="person" color={content} size={avatarGlyphSize(size)} />
      ) : (
        // Fixed size: scaled-up initials would overflow the circle, and the name next to it scales.
        // Below 28, one initial.
        <NativeText
          allowFontScaling={false}
          numberOfLines={1}
          style={[theme.textStyle('ui', 700), { fontSize: avatarFontSize(size), lineHeight: undefined, color: content }]}
        >
          {letters}
        </NativeText>
      )}
      {shown !== null ? (
        <Image
          source={shown}
          cachePolicy="memory-disk"
          transition={null}
          contentFit="cover"
          recyclingKey={shown.uri}
          accessible={false}
          onError={() => setFailedUri(shown.uri)}
          style={avatarPhotoStyle(size)}
        />
      ) : null}
      {isActive ? <View style={presenceDot(theme.colors, size, surface)} /> : null}
    </View>
  );
}
