import type {PersonPhoto} from '@beacon/core';
import {Avatar, AvatarContext} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useState} from 'react';
import {useSlottedContext} from 'react-aria-components';
import {Initials, type InitialsSize} from '../app/Initials';
import {PresenceDot} from './PresenceDot';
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
 *   like the rest. Inside S2's `UserCard` (the people directory's cards) it reads the card's avatar
 *   size the same way, 48px at card size S, 64px at M and L, 80px at XL, and draws both the photo
 *   and the initials at it: the card's slot styles only S2's own `Avatar`. A card's avatar isn't
 *   overlapped or ringed.
 * - Behaviour: decorative. `alt=""` and `aria-hidden`: the person's name is always next to it, or
 *   the group's label says who's in it. No focus or keyboard model of its own. `isActive` puts
 *   Betelgeuse's presence dot (`PresenceDot`, its own S2 gap) at its bottom end corner, inside the
 *   same `aria-hidden`: whoever shows it says "active now" in words.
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
  /** They're active in Beacon now (Betelgeuse): a dot at the bottom end corner. Say so in words too. */
  isActive?: boolean;
}

/** S2's own switch to its large (touch) scale, as its `useScale` and `--s2-scale` have it. */
const LARGE_SCALE = 'not ((hover: hover) and (pointer: fine))';

const PIXELS: Record<InitialsSize, number> = {S: 20, M: 32, 'card-S': 48, 'card-M': 64, L: 80};

/** The initials' size nearest to an S2 avatar group's (16 to 40px): 20px up to 24, then 32px. */
function initialsSizeFor(groupSize: number): InitialsSize {
  return groupSize <= 24 ? 'S' : 'M';
}

/**
 * The largest size S2's `AvatarGroup` takes (its `size` prop stops at 40). S2 gives a bigger avatar
 * slot only in a `UserCard`: 48, 64 or 80px (at XS, 24px, it would be taken for a group's; Beacon's
 * cards are L).
 */
const LARGEST_GROUP = 40;

/** The initials' size for an S2 UserCard's avatar slot: 48px, 64px, or 80px at XL. */
function initialsSizeForCard(cardAvatar: number): InitialsSize {
  if (cardAvatar >= PIXELS.L) return 'L';
  return cardAvatar >= PIXELS['card-M'] ? 'card-M' : 'card-S';
}

/**
 * Where an S2 container's avatar slot puts the person: in a stacked group (`AvatarGroup`, which
 * says its avatars sit over a background), in a user card (a slot bigger than any group's), or
 * neither (tags and menus size their avatars with a line height, and are left alone).
 */
function placeIn(slot: {size?: unknown; isOverBackground?: boolean} | null | undefined) {
  const size = typeof slot?.size === 'number' ? slot.size : null;
  if (size === null) return null;
  if (size > LARGEST_GROUP) return {kind: 'card', initials: initialsSizeForCard(size)} as const;
  if (slot?.isOverBackground === true) return {kind: 'group', initials: initialsSizeFor(size)} as const;
  return null;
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
export function PersonAvatar({name, id, photo, size = 'M', isActive = false}: PersonAvatarProps) {
  // S2's AvatarGroup tells its avatars their size, and that they sit over a background; its
  // UserCard tells its avatar a size too, without overlapping it; other S2 containers with avatar
  // slots (tags, menus) are left alone.
  const place = placeIn(useSlottedContext(AvatarContext, 'avatar'));
  const isInGroup = place?.kind === 'group';
  const initialsSize = place?.initials ?? size;
  const scale = useMediaQuery(LARGE_SCALE, false) ? 1.25 : 1;
  // Kept unparsed (`photo` may be missing in data saved by an older version): no photo, initials.
  // The thumbnail is 128px: enough for up to 64px on a screen of twice the density.
  const src = photo ? (initialsSize === 'L' ? photo.large : photo.thumb) : null;
  const [settled, setSettled] = useState<{src: string; state: PhotoState} | null>(null);
  const state: PhotoState = settled !== null && settled.src === src ? settled.state : 'loading';

  const initials = <Initials name={name} id={id} size={initialsSize} />;
  const dot = isActive && <PresenceDot size={initialsSize === 'L' ? 'L' : 'M'} />;
  if (src === null || state === 'failed') {
    if (!isInGroup && !isActive) return initials;
    return (
      <span aria-hidden="true" className={frame({isInGroup})}>
        {initials}
        {dot}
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
      {dot}
    </span>
  );
}
