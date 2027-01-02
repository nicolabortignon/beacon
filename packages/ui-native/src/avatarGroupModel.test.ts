import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import {
  avatarGroupContents,
  avatarGroupItemOffset,
  avatarGroupLabel,
  avatarRing,
  overflowLabel,
  overflowLabelFont,
  type AvatarGroupSize,
} from './avatarGroupModel';

const people = ['Ada Lovelace', 'Ben Okafor', 'Cy Twombly', 'Dana Scully', 'Ed Norton'].map((name, index) => ({ id: `u${index}`, name }));
const SIZES: readonly AvatarGroupSize[] = [16, 20, 24, 28, 32, 36, 40];

describe('avatarGroupContents', () => {
  it('shows everyone without a maximum, as S2 does', () => {
    expect(avatarGroupContents(people)).toEqual({ visible: people, overflow: 0 });
  });

  it('shows the first `max` people and counts the rest', () => {
    const { visible, overflow } = avatarGroupContents(people, 3);
    expect(visible.map((person) => person.name)).toEqual(['Ada Lovelace', 'Ben Okafor', 'Cy Twombly']);
    expect(overflow).toBe(2);
  });

  it('shows everyone when they fit within `max`', () => {
    expect(avatarGroupContents(people, 5)).toEqual({ visible: people, overflow: 0 });
    expect(avatarGroupContents(people, 9)).toEqual({ visible: people, overflow: 0 });
  });

  it('always shows at least one avatar, and rounds a fractional maximum down', () => {
    expect(avatarGroupContents(people, 0)).toMatchObject({ overflow: 4 });
    expect(avatarGroupContents(people, -2).visible).toHaveLength(1);
    expect(avatarGroupContents(people, 2.9)).toMatchObject({ overflow: 3 });
  });

  it('has nothing to show for nobody', () => {
    expect(avatarGroupContents([], 3)).toEqual({ visible: [], overflow: 0 });
  });
});

describe('overflowLabel', () => {
  it('is "+N" for the people without an avatar, and nothing when everyone shows', () => {
    expect(overflowLabel(12)).toBe('+12');
    expect(overflowLabel(1)).toBe('+1');
    expect(overflowLabel(0)).toBeNull();
  });
});

describe('avatarGroupLabel', () => {
  it('names one, two or three people by their first names', () => {
    expect(avatarGroupLabel(people.slice(0, 1))).toBe('Ada');
    expect(avatarGroupLabel(people.slice(0, 2))).toBe('Ada and Ben');
    expect(avatarGroupLabel(people.slice(0, 3))).toBe('Ada, Ben and Cy');
  });

  it('names two and counts the others from four people on, whether or not their avatars show', () => {
    expect(avatarGroupLabel(people.slice(0, 4))).toBe('Ada, Ben and 2 others');
    expect(avatarGroupLabel(people)).toBe('Ada, Ben and 3 others');
  });

  it('uses a single-word name whole, ignores stray spaces, and is empty for nobody', () => {
    expect(avatarGroupLabel([{ name: '  Zoë   Ng ' }, { name: 'Madonna' }])).toBe('Zoë and Madonna');
    expect(avatarGroupLabel([{ name: '王小明' }])).toBe('王小明');
    expect(avatarGroupLabel([])).toBe('');
  });
});

describe('avatarGroupItemOffset', () => {
  it('overlaps each avatar after the first by a quarter of its size', () => {
    expect(avatarGroupItemOffset(0, 24)).toEqual({ marginStart: 0 });
    expect(avatarGroupItemOffset(1, 24)).toEqual({ marginStart: -6 });
    expect(avatarGroupItemOffset(4, 40)).toEqual({ marginStart: -10 });
  });

  it('uses the leading edge, so the overlap flips in right-to-left layouts', () => {
    expect(Object.keys(avatarGroupItemOffset(1, 32))).toEqual(['marginStart']);
  });
});

describe('avatarRing', () => {
  it('outlines each avatar 1px in the colour of what the group sits on, as S2 does', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      expect(avatarRing(c, 'base')).toEqual({ outlineWidth: 1, outlineColor: c.backgroundBase, outlineStyle: 'solid' });
      expect(avatarRing(c, 'layer1').outlineColor).toBe(c.backgroundLayer1);
      expect(avatarRing(c, 'layer2').outlineColor).toBe(c.backgroundLayer2);
      expect(avatarRing(c, 'elevated').outlineColor).toBe(c.backgroundElevated);
    }
  });
});

describe('overflowLabelFont', () => {
  it('is Geist Mono 12 on the smallest groups, where S2 uses 11 and 12', () => {
    expect(overflowLabelFont(16)).toEqual({ variant: 'meta' });
    expect(overflowLabelFont(20)).toEqual({ variant: 'meta' });
  });

  it('is Switzer at S2’s size from 24 on: 14, then a step larger for each size', () => {
    expect(SIZES.slice(2).map((size) => overflowLabelFont(size))).toEqual([14, 16, 18, 20, 22].map((fontSize) => ({ variant: 'ui', fontSize })));
  });

  it('never sets Switzer below 14, as Beacon’s type rules ask', () => {
    for (const size of SIZES) {
      const font = overflowLabelFont(size);
      if (font.variant === 'ui') expect(font.fontSize).toBeGreaterThanOrEqual(14);
    }
  });
});
