// Pure Avatar photo logic (no React Native or expo-image runtime imports, so it can be unit-tested
// in Node): which photo an avatar draws over the initials, and where. The initials' own rules
// (letters, colours, sizes) are in componentModel.ts.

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
