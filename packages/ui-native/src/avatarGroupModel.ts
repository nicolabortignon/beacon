// Pure AvatarGroup logic (no React Native runtime imports, so it can be unit-tested in Node): which
// avatars show, the "+N" after them, the group's accessible name, and its sizes.

import { borderWidth, fontSize, spacing, type ColorPalette } from '@beacon/tokens';
import type { AvatarPhoto } from './avatarModel';

/** S2's AvatarGroup sizes, in points: each avatar's diameter. */
export type AvatarGroupSize = 16 | 20 | 24 | 28 | 32 | 36 | 40;

export interface AvatarGroupPerson {
  readonly id: string;
  readonly name: string;
  /** Their photo, over their initials, as `Avatar` takes it. */
  readonly photo?: AvatarPhoto | null;
}

export interface AvatarGroupContents<P> {
  /** The people whose avatars show, in order. */
  readonly visible: readonly P[];
  /** How many more there are; the group shows "+N" after the avatars when it's above 0. */
  readonly overflow: number;
}

/**
 * How many people a group stands for: `total` when it's given, for a group whose `people` are only
 * the first few (a group chat's list has up to 5 of its members), and never fewer than `people`.
 * Without a usable `total`, the people given.
 */
export function avatarGroupTotal(peopleGiven: number, total?: number): number {
  return total === undefined || !Number.isFinite(total) ? peopleGiven : Math.max(peopleGiven, Math.floor(total));
}

/**
 * Who shows: everyone, or the first `max` (at least one) and a count of the rest. Without `max`,
 * everyone shows, as in S2, whose group has no limit of its own. The rest counts from `total` when
 * it's given ("+18" for the first 2 of 20), otherwise from `people`.
 */
export function avatarGroupContents<P>(people: readonly P[], max?: number, total?: number): AvatarGroupContents<P> {
  const limit = max === undefined || !Number.isFinite(max) ? people.length : Math.max(1, Math.floor(max));
  const visible = people.slice(0, limit);
  return { visible, overflow: visible.length === 0 ? 0 : avatarGroupTotal(people.length, total) - visible.length };
}

/** The visible count after the avatars, S2's `label` ("+12"); null when everyone shows. */
export function overflowLabel(overflow: number): string | null {
  return overflow > 0 ? `+${overflow}` : null;
}

/** How many people the accessible name names before "and N others". */
const NAMED_PEOPLE = 2;

/** A person's first name, for the group's accessible name: the first word of their name. */
function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}

/**
 * The group's accessible name, with first names as the playbook's person display asks (§4.6 "Groups
 * of people"): "Ada", "Ada and Ben", "Ada, Ben and Cy", then "Ada, Ben and 3 others". It counts
 * everyone, not only the avatars that show, and `total` people when it's given: the first 2 of 20
 * are "Ada, Ben and 18 others", and "Ada, Ben and 1 other" when the third isn't among `people`.
 * Callers can put it in a sentence ("Seen by …").
 */
export function avatarGroupLabel(people: readonly { readonly name: string }[], total?: number): string {
  const names = people.map((person) => firstName(person.name));
  const everyone = avatarGroupTotal(names.length, total);
  if (names.length === 0) return '';
  if (everyone === 1) return names[0] ?? '';
  // Naming one more person is as short as "and 1 other".
  if (everyone === names.length && everyone <= NAMED_PEOPLE + 1) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const named = names.slice(0, NAMED_PEOPLE);
  const others = everyone - named.length;
  return `${named.join(', ')} and ${others} ${others === 1 ? 'other' : 'others'}`;
}

/**
 * Where each avatar goes: after the first, each overlaps the one before by a quarter of its size, as
 * in S2 (`marginStart: calc(var(--size) / -4)`). `marginStart` is the leading edge, so in a
 * right-to-left layout the stack starts at the right and overlaps the other way.
 */
export function avatarGroupItemOffset(index: number, size: AvatarGroupSize): { readonly marginStart: number } {
  return { marginStart: index === 0 ? 0 : -size / 4 };
}

/** What the group sits on: the ring round each avatar is this colour, as S2's is the container's. */
export type AvatarGroupBackground = 'base' | 'layer1' | 'layer2' | 'elevated';

export interface AvatarRing {
  readonly outlineWidth: number;
  readonly outlineColor: string;
  readonly outlineStyle: 'solid';
}

/**
 * S2 outlines each avatar in a group (`isOverBackground`) in its container's background colour, 1px
 * below 64px, so overlapping avatars stay apart. An outline takes no space, as in S2.
 */
export function avatarRing(c: ColorPalette, background: AvatarGroupBackground): AvatarRing {
  const color = { base: c.backgroundBase, layer1: c.backgroundLayer1, layer2: c.backgroundLayer2, elevated: c.backgroundElevated }[background];
  return { outlineWidth: borderWidth[100], outlineColor: color, outlineStyle: 'solid' };
}

/** The gap between the last avatar and "+N": S2's `marginStart: 8`. */
export const OVERFLOW_LABEL_GAP = spacing[100];

/**
 * Where "+N" goes: after the avatars (`end`), as in S2, or centred under them (`below`), a Beacon
 * arrangement for a fixed square slot such as a list row's leading avatar, where S2's row is too wide.
 * Below, it sits straight under the avatars: its 16pt line already leaves a little space above.
 */
export type AvatarGroupOverflowPosition = 'end' | 'below';

/** How wide the avatars of a group are, in points: S2's overlapping row of `shown` avatars `size` across. */
export function avatarRowWidth(shown: number, size: AvatarGroupSize): number {
  return shown <= 0 ? 0 : size + (shown - 1) * (size + avatarGroupItemOffset(1, size).marginStart);
}

// S2 sets the label in its UI font one step larger for each group size, from ui-xs at 16 to ui-3xl
// at 40. Group sizes are absolute, so these are the steps' sizes at S2's default (desktop) scale.
const S2_LABEL_FONT_STEP = { 16: 50, 20: 75, 24: 100, 28: 200, 32: 300, 36: 400, 40: 500 } as const satisfies Record<AvatarGroupSize, keyof typeof fontSize.desktop>;

export type OverflowLabelFont = { readonly variant: 'meta' } | { readonly variant: 'ui'; readonly fontSize: number };

/**
 * The "+N" label's type: S2's size for the group, with Beacon's type rules. 12px and below is Geist
 * Mono 12 (`meta`; S2's 11px at size 16 goes up to it), and from 14px it's Switzer at S2's size:
 * 14 at 24, up to 22 at 40.
 */
export function overflowLabelFont(size: AvatarGroupSize): OverflowLabelFont {
  const s2Size = fontSize.desktop[S2_LABEL_FONT_STEP[size]];
  return s2Size <= 12 ? { variant: 'meta' } : { variant: 'ui', fontSize: s2Size };
}
