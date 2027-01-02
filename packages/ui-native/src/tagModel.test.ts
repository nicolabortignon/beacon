import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { tagColors, tagHitSlop, tagRemoveLabel } from './tagModel';

describe('tagColors', () => {
  it('is neutral grey, darker while pressed, in both schemes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      expect(tagColors(c, { pressed: false })).toEqual({ background: c.gray[200], content: c.neutralContent });
      expect(tagColors(c, { pressed: true }).background).toBe(c.gray[300]);
    }
  });

  it('takes S2’s disabled colours while it can’t be removed, pressed or not', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      const disabled = { background: c.disabledBackground, content: c.disabledContent };
      expect(tagColors(c, { pressed: false, disabled: true })).toEqual(disabled);
      expect(tagColors(c, { pressed: true, disabled: true })).toEqual(disabled);
    }
  });
});

describe('tagRemoveLabel', () => {
  it('says that pressing removes it', () => {
    expect(tagRemoveLabel('Ada Lovelace')).toBe('Remove Ada Lovelace');
  });
});

describe('tagHitSlop', () => {
  it('reaches the touch target, and never below zero', () => {
    expect(tagHitSlop(30, 44)).toBe(7);
    expect(tagHitSlop(31, 48)).toBe(9);
    expect(tagHitSlop(50, 44)).toBe(0);
  });
});
