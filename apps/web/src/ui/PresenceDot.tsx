import {style} from '@react-spectrum/s2/style' with {type: 'macro'};

/*
 * PresenceDot: the "active now" dot on a person's avatar (Betelgeuse).
 *
 * - The S2 gap (S2 1.9.0): no presence badge. Considered: `StatusLight` (needs a visible label and
 *   sits beside content, not on an avatar; used where the words fit: the conversation header says
 *   "Active now" with one), `Badge` (a text pill), `NotificationBadge` (numbers, or a dot meaning
 *   "something new", placed by the control it sits on), and `Avatar` and `AvatarGroup` (no status
 *   slot). So it's drawn with the style macro and placed on `PersonAvatar`, the one avatar every
 *   screen uses, which takes `isActive`.
 * - What it composes: nothing; a span at the bottom end corner of the avatar's frame.
 * - Tokens: the S2 `positive` background (the colour StatusLight's positive light uses), a ring
 *   of 2 in the colour of what the avatar sits on (`--s2-container-bg`, as S2's AvatarGroup rings
 *   its avatars), `full` radius; 10px on a 32px avatar (M), 20px on an 80px one (L), scaling with
 *   S2's touch scale as the avatar does. In forced colours, `ButtonText` on a `Background` ring
 *   (it opts out of forced-colour adjustment, as list rows do), so it still shows.
 * - Behaviour: decorative, inside the avatar's `aria-hidden`, and never the only place the state
 *   is given: every row and header that shows it also says "active now" (a row's name, the
 *   header's status light). No focus or keyboard model.
 * - Its exit: an S2 avatar with a status slot, or a presence badge.
 */

export type PresenceDotSize = 'M' | 'L';

const dot = style<{size: PresenceDotSize}>({
  position: 'absolute',
  bottom: 0,
  insetEnd: 0,
  size: {size: {M: 10, L: 20}},
  borderRadius: 'full',
  backgroundColor: {default: 'positive', forcedColors: 'ButtonText'},
  outlineStyle: 'solid',
  outlineWidth: 2,
  outlineColor: {default: '--s2-container-bg', forcedColors: 'Background'},
  forcedColorAdjust: 'none'
});

/** The dot itself, for a positioned avatar frame (`PersonAvatar` with `isActive`). */
export function PresenceDot({size = 'M'}: {size?: PresenceDotSize}) {
  return <span data-presence="active" className={dot({size})} />;
}
