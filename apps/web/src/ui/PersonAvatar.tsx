import type {PersonPhoto} from '@beacon/core';
import {Avatar, AvatarContext} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useState} from 'react';
import {useSlottedContext} from 'react-aria-components';
import {Initials, type InitialsSize} from '../app/Initials';
import {useMediaQuery} from './useMediaQuery';

/*
 * PersonAvatar: a person as a picture, their photo or their initials (Canopus). The one component
 * every screen uses for a person; nothing else draws `Initials`.
 *
 * - The S2 gap: S2 1.9.0's `Avatar` draws an image and nothing else. It has no initials for a
 *   person without a photo and no fallback when the image fails (its `Image` would show an empty
 *   grey circle), so it's composed with Beacon's `Initials`. Considered: `Avatar` alone (no
 *   fallback); S2's `Image` with `renderError` (no circle, and none of `Avatar`'s sizes or its
 *   place in `AvatarGroup`).
 * - What it composes: S2's `Avatar` (the photo: `thumb`, 128px, in lists; `large`, up to 512px, at
 *   L) over Beacon's `Initials`, which show while the photo loads and take its place for good, for
 *   that photo's path, if it fails (React hands the image's `load` and `error` to its parents).
 *   Without a photo, `Initials` alone, exactly as before.
 * - Tokens: no colour of its own; S2's grey placeholder under the photo is made transparent, as
 *   the initials are the placeholder (`NO_PLACEHOLDER`, below). The `Initials` sizes, 32px (M)
 *   and 80px (L), and in a group 20px (for groups up to 24px; Beacon's are 20) or 32px; at the
 *   touch scale S2 scales them by 1.25 but draws `Avatar` at the size it's given, so the photo is
 *   given the scaled size too (S2's own `useScale` query). Inside S2's `AvatarGroup` it reads the
 *   group's size from `AvatarContext`, and overlaps by a quarter of it and draws the ring (`1`,
 *   border-width-100, in `--s2-container-bg`) itself, so a person without a photo sits in the row
 *   like the rest.
 * - Behaviour: decorative. `alt=""` and `aria-hidden`: the person's name is always next to it, or
 *   the group's label says who's in it. No focus or keyboard model of its own.
 * - Its exit: an S2 `Avatar` with a fallback (initials, or a `renderError`), and sizes that follow
 *   the scale.
 */

/** M (32px) for list rows and headers, L (80px) for a profile. */
export type PersonAvatarSize = 'M' | 'L';

export interface PersonAvatarProps {
  /** The person's name: their initials come from it. */
  name: string;
  /** Their account ID, for their colour, the same everywhere. Without it, the circle is grey. */
  id?: string;
  /** Their photo, or null for their initials. */
  photo: PersonPhoto | null;
  size?: PersonAvatarSize;
}

/** S2's own switch to its large (touch) scale, as its `useScale` and `--s2-scale` have it. */
const LARGE_SCALE = 'not ((hover: hover) and (pointer: fine))';

const PIXELS: Record<InitialsSize, number> = {S: 20, M: 32, L: 80};

/** The initials' size nearest to an S2 avatar group's (16 to 40px): 20px up to 24, then 32px. */
function initialsSizeFor(groupSize: number): InitialsSize {
  return groupSize <= 24 ? 'S' : 'M';
}

const frame = style<{isInGroup: boolean}>({
  position: 'relative',
  display: 'inline-flex',
  flexShrink: 0,
  borderRadius: 'full',
  // In an AvatarGroup, as S2 does to its avatars: a ring in the colour of what it sits on, and a
  // quarter of the size over the one before (S2's `calc(var(--size) / -4)`, scaled as the circles).
  outlineStyle: {default: 'none', isInGroup: 'solid'},
  outlineWidth: 1,
  outlineColor: '--s2-container-bg',
  marginStart: {
    default: 0,
    isInGroup: {
      default: 'calc(var(--size) * var(--s2-scale) / -4)',
      ':first-child': 0
    }
  }
});

// Over the initials, hidden until it has loaded: S2's Avatar is a grey circle until then. Two
// styles, not one with a condition: S2's `styles` props take only a static style's properties.
const loadingPhoto = style({position: 'absolute', top: 0, insetStart: 0, visibility: 'hidden'});
const shownPhoto = style({position: 'absolute', top: 0, insetStart: 0, visibility: 'visible'});

// S2's Image (inside its Avatar) keeps a gray-100 background under the photo, its own placeholder,
// and fades a photo that took over 200ms to load in over 500ms: a grey circle flashed between the
// initials and the photo. Here the initials are the placeholder, so the circle is transparent and
// the photo fades in over them. `UNSAFE_style` because S2's `styles` can't set a background: an
// exception to the playbook's rule 3, documented here, that adds no colour and only takes S2's
// placeholder away. Considered: keeping the photo hidden until S2's fade ends, but nothing says
// when it does, short of copying S2's 200ms rule.
const NO_PLACEHOLDER = {backgroundColor: 'transparent'} as const;

type PhotoState = 'loading' | 'shown' | 'failed';

/**
 * A person's photo, or their initials in their colour: the initials show while the photo loads,
 * and instead of it when it fails. Decorative: the name is always next to it.
 */
export function PersonAvatar({name, id, photo, size = 'M'}: PersonAvatarProps) {
  // S2's AvatarGroup tells its avatars their size, and that they sit over a background; other S2
  // containers with avatar slots (tags, cards) size theirs without overlapping them.
  const group = useSlottedContext(AvatarContext, 'avatar');
  const isInGroup = group?.isOverBackground === true && typeof group.size === 'number';
  const initialsSize = isInGroup ? initialsSizeFor(group.size as number) : size;
  const scale = useMediaQuery(LARGE_SCALE, false) ? 1.25 : 1;
  // Kept unparsed (`photo` may be missing in data saved by an older version): no photo, initials.
  const src = photo ? (initialsSize === 'L' ? photo.large : photo.thumb) : null;
  const [settled, setSettled] = useState<{src: string; state: PhotoState} | null>(null);
  const state: PhotoState = settled !== null && settled.src === src ? settled.state : 'loading';

  const initials = <Initials name={name} id={id} size={initialsSize} />;
  if (src === null || state === 'failed') {
    if (!isInGroup) return initials;
    return (
      <span aria-hidden="true" className={frame({isInGroup})}>
        {initials}
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      data-photo={state}
      className={frame({isInGroup})}
      onLoad={() => setSettled({src, state: 'shown'})}
      onError={() => setSettled({src, state: 'failed'})}>
      {initials}
      {/* Its size, ring and overlap are set here, not by the group around it. */}
      <AvatarContext.Provider value={null}>
        <Avatar
          src={src}
          alt=""
          size={PIXELS[initialsSize] * scale}
          styles={state === 'shown' ? shownPhoto : loadingPhoto}
          UNSAFE_style={NO_PLACEHOLDER}
        />
      </AvatarContext.Provider>
    </span>
  );
}
