import { Image } from 'expo-image';
import { useState } from 'react';
import { Text as NativeText, View, type StyleProp, type ViewStyle } from 'react-native';
import { avatarPhoto, avatarPhotoStyle, type AvatarPhoto } from './avatarModel';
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
 */
export function Avatar({ name, id, photo, size = 40, style }: AvatarProps) {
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
    </View>
  );
}
