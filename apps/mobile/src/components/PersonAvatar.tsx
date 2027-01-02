// A person's avatar, wherever the app shows one (Canopus): their profile photo over their initials,
// through the kit's Avatar, so no screen picks a photo or an address itself. The photo's variant
// suits the avatar's size on this screen (`thumb` for small ones, `large` for the profile's), it's
// loaded from the connected server with the session's token, and only from a path on that server
// (lib/media/urls.ts). The initials show without a photo, while it loads and if it fails.

import type { PersonPhoto } from '@beacon/core';
import { Avatar } from '@beacon/ui-native';
import { useMemo } from 'react';
import { PixelRatio, type StyleProp, type ViewStyle } from 'react-native';
import type { ApiClient } from '@/lib/api';
import { createPhotoSource, type PhotoSource } from '@/lib/media/urls';
import { useSession } from '@/lib/session';

/** Who an avatar is of: any person the server sends (`UserSummary`, `User`, `OrgChartPerson`). */
export interface AvatarPerson {
  /** Their account ID, which gives their initials their colour; leave it out while it isn't known. */
  readonly id?: string;
  readonly displayName: string;
  /** Their photo; null or left out without one. */
  readonly photo?: PersonPhoto | null;
}

// One photo source per session and screen density, shared by every avatar: a new token is a new
// client, and its photo requests (with the old token) go with the old one.
const sources = new WeakMap<ApiClient, { readonly pixelRatio: number; readonly source: PhotoSource }>();
const noPhotos: PhotoSource = () => null;

function photoSourceFor(api: ApiClient | null, pixelRatio: number): PhotoSource {
  if (api === null) return noPhotos;
  const known = sources.get(api);
  if (known !== undefined && known.pixelRatio === pixelRatio) return known.source;
  const source = createPhotoSource(api, pixelRatio);
  sources.set(api, { pixelRatio, source });
  return source;
}

/**
 * Turns a person's photo into what the kit's avatars load, for the kit's composites that take a
 * photo rather than a person (notifications, chat): `photoSource(person.photo, 40)`.
 */
export function usePhotoSource(): PhotoSource {
  const { api } = useSession();
  const pixelRatio = PixelRatio.get();
  return useMemo(() => photoSourceFor(api, pixelRatio), [api, pixelRatio]);
}

export interface PersonAvatarProps {
  person: AvatarPerson;
  /** Diameter in points: the kit's sizes (44 in list rows, 88 on a profile). */
  size?: number;
  /** They're active in Beacon now (Betelgeuse): the kit's dot. Say it in words beside it too. */
  isActive?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** A person's photo over their initials, hidden from screen readers: their name is always beside it. */
export function PersonAvatar({ person, size = 40, isActive, style }: PersonAvatarProps) {
  const photoSource = usePhotoSource();
  return <Avatar name={person.displayName} id={person.id} photo={photoSource(person.photo, size)} size={size} isActive={isActive} style={style} />;
}
