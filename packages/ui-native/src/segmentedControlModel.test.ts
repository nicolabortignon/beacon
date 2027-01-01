import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { segmentColors, segmentPosition, segmentTrackColor } from './segmentedControlModel';

const schemes = ['light', 'dark'] as const;

describe('segmentColors', () => {
  it('shows the selected segment on the base layer inside a strong grey border, never in the accent colour', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      const selected = segmentColors(c, { selected: true, pressed: false });
      expect(selected).toEqual({ background: c.gray[25], border: c.gray[900], label: c.neutralContent });
      expect(Object.values(selected)).not.toContain(c.accentBackground);
      expect(Object.values(selected)).not.toContain(c.accentContent);
    }
  });

  it('shows other segments as subdued text straight on the grey track', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(segmentTrackColor(c)).toBe(c.gray[100]);
      expect(segmentColors(c, { selected: false, pressed: false })).toEqual({
        background: 'transparent',
        border: 'transparent',
        label: c.neutralSubduedContent,
      });
    }
  });

  it('moves a pressed segment one step along the grey ramp, fill and text', () => {
    const c = colors.light;
    expect(segmentColors(c, { selected: false, pressed: true })).toEqual({
      background: c.gray[200],
      border: 'transparent',
      label: c.neutralContent,
    });
  });

  it('leaves the selected segment as it is when pressed, because pressing it does nothing', () => {
    const c = colors.dark;
    expect(segmentColors(c, { selected: true, pressed: true })).toEqual(segmentColors(c, { selected: true, pressed: false }));
  });
});

describe('segmentPosition', () => {
  it('says which tab of how many, as VoiceOver does for a tab bar', () => {
    expect(segmentPosition(0, 2)).toBe('tab, 1 of 2');
    expect(segmentPosition(2, 3)).toBe('tab, 3 of 3');
  });
});
