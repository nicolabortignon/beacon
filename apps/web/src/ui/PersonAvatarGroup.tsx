import type {PersonPhoto} from '@beacon/core';
import {AvatarGroup} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {plural} from '../lib/format';
import {metaFont} from './meta' with {type: 'macro'};
import {PersonAvatar} from './PersonAvatar';

/*
 * PersonAvatarGroup: a few people overlapping, with "+N" under them for the rest, or after them
 * where there's room. A group chat shows its first three members with it, in the conversation list
 * and the thread's header (`ConversationAvatar`; Hadar, photos from Canopus), and a group's Members
 * panel its first five, the count after them. Under a post (Canopus part 5) it shows the last three
 * people to react, inside the reaction pill between the emoji and the count
 * (`ReactionSummaryButton`), and, for those who may see who, the last three to see it, before
 * "Seen by 57" (`SeenBy`). Those have no "+N" (no `total`): the count beside them already says how
 * many, and the pill has no room under it. It was InitialsGroup, drawn with initials alone, until
 * Beacon had photos.
 *
 * - The S2 gap: S2 1.9.0's `AvatarGroup` is the overlapping row, but its "+N" `label` goes only
 *   after the avatars, which would push a list row's name out of line with the others (the leading
 *   cell is as wide as three avatars, 50px), and at sizes 16 and 20 it sets the label in Switzer at
 *   11 and 12px, below Beacon's 14px minimum. So the label is Beacon's: under the group, or after
 *   it, 8px along as S2's, where there's room.
 * - What it composes: S2's `AvatarGroup` at size 20 (the overlap of a quarter and the ring come
 *   with it) of `PersonAvatar`s, each a photo or, without one, their initial in their colour at the
 *   same size; "+N" centred under them, or after them on the same line (`countPlacement`).
 * - Tokens: "+N" in Beacon's meta type (Geist Mono 12 on a 16px line, `metaFont()`) in `gray-700`,
 *   or `ButtonText` in forced colours.
 * - Behaviour: decorative. Hidden from screen readers as a whole: every use so far sits next to a
 *   name that says who the group is, or inside a button whose name says what it opens ("14
 *   reactions: Like, Celebrate and Love", "Seen by 57"), where the faces repeat the top of the list
 *   it opens. The S2 group still gets a name ("Priya Raman, Theo Mensah and 17 others", as §4.6
 *   words a labelled group), for the day a use shows it. It has no focus or keyboard model of its
 *   own. Its rings are drawn in `--s2-container-bg`, so what it sits on sets that to its own colour
 *   (the post card, and the reaction pill while hovered).
 * - Its exit: S2's `AvatarGroup` with its own `label`, if the label can go under the avatars or the
 *   slot can be wider.
 */

/** Someone in the group: their account ID picks their colour; their photo, if they have one. */
export interface PersonAvatarGroupPerson {
  id: string;
  name: string;
  photo: PersonPhoto | null;
}

export interface PersonAvatarGroupProps {
  /** The people in the group, in order: everyone, or its first few with `total`. The first show. */
  people: readonly PersonAvatarGroupPerson[];
  /** Show at most this many; the rest becomes "+N". Everyone shows without it. */
  max?: number;
  /**
   * How many people the group stands for, when `people` are only the first few: "+N" counts from
   * it ("+17" for the first 2 of 19). Never fewer than `people`.
   */
  total?: number;
  /**
   * Where "+N" goes: under the faces (the default), for a slot as wide as they are, such as a
   * conversation row's leading cell; or after them on the same line, where there's room beside
   * them (a group's Members panel).
   */
  countPlacement?: 'below' | 'after';
}

/** Who shows, and how many more there are: the first `max` (at least one), the rest from `total`. */
export function avatarGroupContents<P>(
  people: readonly P[],
  max?: number,
  total?: number
): {visible: readonly P[]; overflow: number} {
  const limit =
    max === undefined || !Number.isFinite(max) ? people.length : Math.max(1, Math.floor(max));
  const visible = people.slice(0, limit);
  const everyone =
    total === undefined || !Number.isFinite(total)
      ? people.length
      : Math.max(people.length, Math.floor(total));
  return {visible, overflow: visible.length === 0 ? 0 : everyone - visible.length};
}

const names = new Intl.ListFormat('en-GB', {type: 'conjunction'});

/** "Priya Raman and Theo Mensah", or "Priya Raman, Theo Mensah and 17 others". */
export function avatarGroupLabel(shown: readonly string[], overflow: number): string {
  return names.format(overflow > 0 ? [...shown, plural(overflow, 'other', 'others')] : shown);
}

const below = style({
  display: 'inline-flex',
  flexDirection: 'column',
  alignItems: 'center',
  flexShrink: 0
});

// One line: the faces, then "+N" beside them (S2's gap between an avatar group and its label).
const after = style({
  display: 'inline-flex',
  flexDirection: 'row',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0
});

const count = style({
  ...metaFont(),
  whiteSpace: 'nowrap',
  color: {default: 'gray-700', forcedColors: 'ButtonText'}
});

/** A few people's photos or initials overlapping, with "+N" under them for the rest. Decorative. */
export function PersonAvatarGroup({
  people,
  max,
  total,
  countPlacement = 'below'
}: PersonAvatarGroupProps) {
  const {visible, overflow} = avatarGroupContents(people, max, total);
  if (visible.length === 0) return null;
  return (
    <span aria-hidden="true" className={countPlacement === 'after' ? after : below}>
      <AvatarGroup
        size={20}
        aria-label={avatarGroupLabel(
          visible.map(person => person.name),
          overflow
        )}>
        {visible.map(person => (
          <PersonAvatar key={person.id} name={person.name} id={person.id} photo={person.photo} />
        ))}
      </AvatarGroup>
      {overflow > 0 && <span className={count}>+{overflow}</span>}
    </span>
  );
}
