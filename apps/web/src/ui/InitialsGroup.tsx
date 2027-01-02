import {size as scaled, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Initials} from '../app/Initials';
import {metaFont} from './meta' with {type: 'macro'};

/*
 * InitialsGroup: S2's `AvatarGroup` pattern for people without photos, drawn with Beacon's
 * initials. A group chat's row in the conversation list uses it (Hadar).
 *
 * - The S2 gap: S2 1.9.0's `AvatarGroup` styles only S2 `Avatar` children (through
 *   `AvatarContext`: the overlap, the size and the ring). S2's `Avatar` draws an image and nothing
 *   else: it has no initials or fallback, and Beacon has no photos yet (playbook §4.6). Its "+N"
 *   `label` goes only after the avatars, which is too wide for a list row's 32px leading slot, and
 *   at sizes 16 and 20 it sets the label in Switzer at 11 and 12px, below Beacon's 14px minimum.
 * - What it composes: Beacon's `Initials` (size S, 20px, one initial), in S2's overlapping row,
 *   with "+N" centred under them.
 * - Tokens: S2's overlap, a quarter of the size (S2's `calc(var(--size) / -4)`), through `size()`
 *   so it scales with the circles at the touch scale; each circle outlined `1` (border-width-100) in
 *   `--s2-container-bg`, the colour of what it sits on, as S2's `isOverBackground`; "+N" in Beacon's
 *   meta type (Geist Mono 12 on a 16px line, `metaFont()`) in `gray-700`, or `ButtonText` in
 *   forced colours.
 * - Behaviour: decorative. Hidden from screen readers as a whole: every use so far sits next to a
 *   name that says who the group is. It has no focus or keyboard model of its own. A labelled group
 *   ("Seen by Maya, Ben and 12 others", §4.6) would add `role="group"` and that name.
 * - Its exit: once Beacon has photos and `PersonAvatar` (Canopus), S2's `AvatarGroup` of avatars,
 *   if S2's `label` can go under them or the slot can be wider.
 */

/** Someone in the group: their account ID picks their colour. */
export interface InitialsGroupPerson {
  id: string;
  name: string;
}

export interface InitialsGroupProps {
  /** The people in the group, in order: everyone, or its first few with `total`. The first show. */
  people: readonly InitialsGroupPerson[];
  /** Show at most this many; the rest becomes "+N". Everyone shows without it. */
  max?: number;
  /**
   * How many people the group stands for, when `people` are only the first few: "+N" counts from
   * it ("+17" for the first 2 of 19). Never fewer than `people`.
   */
  total?: number;
}

/** Who shows, and how many more there are: the first `max` (at least one), the rest from `total`. */
export function initialsGroupContents<P>(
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

const group = style({
  display: 'inline-flex',
  flexDirection: 'column',
  alignItems: 'center',
  flexShrink: 0
});

const row = style({
  display: 'flex'
});

const item = style({
  display: 'flex',
  borderRadius: 'full',
  outlineStyle: 'solid',
  outlineWidth: 1,
  outlineColor: '--s2-container-bg',
  // A quarter of the 20px circle, scaled with it.
  marginStart: {
    default: scaled(-5),
    ':first-child': 0
  }
});

const count = style({
  ...metaFont(),
  whiteSpace: 'nowrap',
  color: {default: 'gray-700', forcedColors: 'ButtonText'}
});

/** A few people's initials overlapping, with "+N" under them for the rest. Decorative. */
export function InitialsGroup({people, max, total}: InitialsGroupProps) {
  const {visible, overflow} = initialsGroupContents(people, max, total);
  if (visible.length === 0) return null;
  return (
    <span aria-hidden="true" className={group}>
      <span className={row}>
        {visible.map(person => (
          <span key={person.id} className={item}>
            <Initials name={person.name} id={person.id} size="S" />
          </span>
        ))}
      </span>
      {overflow > 0 && <span className={count}>+{overflow}</span>}
    </span>
  );
}
