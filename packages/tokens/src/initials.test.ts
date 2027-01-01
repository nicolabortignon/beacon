import { describe, expect, it } from 'vitest';
import { initialsColors, initialsHues } from './generated/spectrum';
import { initialsHueFor } from './initials';

/** WCAG 2.x contrast ratio between two `rgb(r, g, b)` colours. */
function contrast(a: string, b: string): number {
  const luminance = (color: string): number => {
    const match = /rgba?\(([^)]+)\)/.exec(color);
    if (!match?.[1]) throw new Error(`Not an rgb() colour: ${color}`);
    const [r = 0, g = 0, bl = 0] = match[1].split(',').map((part) => Number(part.trim()));
    const channel = (value: number): number => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(bl);
  };
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

describe('initials palette', () => {
  it('has the Spectrum 2 hues, without the grays', () => {
    expect(initialsHues.length).toBeGreaterThanOrEqual(12);
    expect(initialsHues).not.toContain('gray');
    expect(initialsHues).not.toContain('silver');
    expect(new Set(initialsHues).size).toBe(initialsHues.length);
  });

  for (const scheme of ['light', 'dark'] as const) {
    it(`gives every hue's initials WCAG AA contrast (4.5:1) in the ${scheme} theme`, () => {
      for (const hue of initialsHues) {
        const { background, content } = initialsColors[scheme][hue];
        expect(contrast(content, background), `${hue} in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it('has a colour for every hue in both schemes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      expect(Object.keys(initialsColors[scheme]).sort()).toEqual([...initialsHues].sort());
    }
  });
});

describe('initialsHueFor', () => {
  const MAYA = '0190a5d2-0000-7000-8000-000000000001';

  it('always picks the same hue for the same ID', () => {
    expect(initialsHueFor(MAYA)).toBe(initialsHueFor(MAYA));
    expect(initialsHues).toContain(initialsHueFor(MAYA));
  });

  it('keeps the mapping fixed, so nobody\u2019s colour changes between releases', () => {
    // Pinned: if this fails, the hash or the hue order changed and everyone would get a new
    // colour. Even adding a hue at the end moves some people, so change these only on purpose.
    expect(initialsHueFor(MAYA)).toBe('orange');
    expect(initialsHueFor('0190a5d2-0000-7000-8000-000000000003')).toBe('indigo');
    expect(initialsHueFor('')).toBe('orange');
  });

  it('spreads people evenly across the hues', () => {
    const counts = new Map<string, number>();
    const people = 100 * initialsHues.length;
    for (let n = 0; n < people; n++) {
      const id = `0190a5d2-${n.toString(16).padStart(4, '0')}-7000-8000-${(n * 7919).toString(16).padStart(12, '0')}`;
      const hue = initialsHueFor(id);
      counts.set(hue, (counts.get(hue) ?? 0) + 1);
    }
    expect(counts.size).toBe(initialsHues.length);
    for (const count of counts.values()) {
      expect(count).toBeGreaterThan(50);
      expect(count).toBeLessThan(150);
    }
  });
});
