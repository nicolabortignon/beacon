// Pure Avatar photo logic (no React Native or expo-image runtime imports, so it can be unit-tested
// in Node): which photo an avatar draws over the initials, and where, and its presence dot. The
// initials' own rules (letters, colours, sizes) are in componentModel.ts.

import { borderWidth, type ColorPalette } from '@beacon/tokens';

/**
 * A person's photo as an avatar loads it: the full address and the headers to send with it (the
 * app's session token: expo-image can't use cookies). The app builds it from the person's
 * `photo`, choosing the variant for the avatar's size; the kit never picks an address itself.
 */
export interface AvatarPhoto {
  readonly uri: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * The photo an avatar draws over its initials: the one it's given, unless there's none, it has no
 * address, or it's the one that failed to load (`failedUri`), and then the initials show alone. A
 * replaced or removed photo answers 404, and a new photo has a new address, so it's tried afresh.
 */
export function avatarPhoto(photo: AvatarPhoto | null | undefined, failedUri: string | null): AvatarPhoto | null {
  if (photo === null || photo === undefined || photo.uri.trim() === '') return null;
  return photo.uri === failedUri ? null : photo;
}

export interface AvatarPhotoStyle {
  readonly position: 'absolute';
  readonly top: 0;
  readonly left: 0;
  readonly width: number;
  readonly height: number;
  readonly borderRadius: number;
}

/**
 * The photo covers the circle exactly, over the initials, with its own radius: rounding the image
 * clips it to the circle and leaves the avatar's own view, and a group's ring round it, as it is.
 */
export function avatarPhotoStyle(size: number): AvatarPhotoStyle {
  return { position: 'absolute', top: 0, left: 0, width: size, height: size, borderRadius: size / 2 };
}

// Presence (Betelgeuse): a dot on the avatar of someone active in Beacon right now.

/** The words for someone active, where there's room for them ("Active now" in a thread's header). */
export const ACTIVE_NOW_TEXT = 'Active now';

/**
 * What the avatar sits on, for the ring round its presence dot (as S2 rings avatars in a group in
 * their container's colour): the page's background by default.
 */
export type AvatarBackground = 'base' | 'layer1' | 'layer2' | 'elevated';

export interface PresenceDotStyle {
  readonly position: 'absolute';
  readonly right: 0;
  readonly bottom: 0;
  readonly width: number;
  readonly height: number;
  readonly borderRadius: number;
  readonly borderWidth: number;
  readonly borderColor: string;
  readonly backgroundColor: string;
}

/**
 * The presence dot: at the avatar's bottom right, in Spectrum 2's positive colour (as a positive
 * status light's dot), a quarter of the avatar across and within S2's status dots (8 to 14 points),
 * with a 2-point ring in what it sits on, so it stays apart from the photo or initials under it.
 */
export function presenceDot(c: ColorPalette, size: number, background: AvatarBackground = 'base'): PresenceDotStyle {
  const dot = Math.min(14, Math.max(8, Math.round(size / 4)));
  const ring = borderWidth[200];
  const outer = dot + ring * 2;
  const ringColor = { base: c.backgroundBase, layer1: c.backgroundLayer1, layer2: c.backgroundLayer2, elevated: c.backgroundElevated }[background];
  return {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: outer,
    height: outer,
    borderRadius: outer / 2,
    borderWidth: ring,
    borderColor: ringColor,
    backgroundColor: c.positiveVisual,
  };
}

/**
 * A person's name as their row or header says it to screen readers where their avatar may show the
 * dot (which is hidden from them, as the avatar is): "Ada Lovelace, active now", or the name alone.
 */
export function presenceLabel(name: string, isActive: boolean): string {
  return isActive ? `${name}, active now` : name;
}
