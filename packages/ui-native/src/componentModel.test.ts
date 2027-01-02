import { colors, initialsColors, initialsHueFor } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { avatarColors, avatarFontSize, combinedLabel, initials, initialsForSize, listItemAccessibility, statusColors, statusGlyph, type StatusVariant } from './componentModel';

describe('initials', () => {
  it('takes the first letters of the first and last words', () => {
    expect(initials('Ada Lovelace')).toBe('AL');
    expect(initials('  ada   byron lovelace ')).toBe('AL');
    expect(initials('Ada')).toBe('A');
  });

  it('keeps accented letters, other scripts and emoji whole', () => {
    expect(initials('élodie durand')).toBe('ÉD');
    expect(initials('李小龍')).toBe('李');
    expect(initials('😀 Smile')).toBe('😀S');
  });

  it('shows a placeholder for an empty name', () => {
    expect(initials('   ')).toBe('?');
  });
});

describe('avatarFontSize', () => {
  it('scales with the avatar but never drops below 14px', () => {
    expect(avatarFontSize(72)).toBe(29);
    expect(avatarFontSize(24)).toBe(14);
  });
});

describe('initialsForSize', () => {
  it('keeps both initials from 28 up, where two letters at 14px fit', () => {
    expect(initialsForSize('AL', 28)).toBe('AL');
    expect(initialsForSize('AL', 44)).toBe('AL');
  });

  it('shows only the first on smaller avatars, down to AvatarGroup’s 16', () => {
    for (const size of [16, 20, 24]) expect(initialsForSize('AL', size)).toBe('A');
    expect(initialsForSize('A', 16)).toBe('A');
  });

  it('keeps a letter outside the Basic Multilingual Plane whole', () => {
    expect(initialsForSize('𝐀𝐋', 20)).toBe('𝐀');
  });
});

describe('statusColors', () => {
  it('uses the semantic colour of each variant and grey for neutral, in both schemes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      expect(statusColors(c, 'negative').visual).toBe(c.negativeVisual);
      expect(statusColors(c, 'notice').content).toBe(c.noticeContent);
      expect(statusColors(c, 'neutral').subtleBackground).toBe(c.gray[100]);
    }
  });
});

describe('statusGlyph', () => {
  it('gives notice and negative different shapes, as S2 does (a diamond and a triangle), so colour isn\'t the only difference', () => {
    expect(statusGlyph('notice')).toBe('notice');
    expect(statusGlyph('negative')).toBe('alert');
  });

  it('gives every coloured variant its own icon, and neutral none', () => {
    const coloured: StatusVariant[] = ['informative', 'positive', 'notice', 'negative'];
    const glyphs = coloured.map(statusGlyph);
    expect(glyphs).not.toContain(null);
    expect(new Set(glyphs).size).toBe(coloured.length);
    expect(statusGlyph('neutral')).toBeNull();
  });
});

describe('combinedLabel', () => {
  it('joins the visible lines and skips empty ones', () => {
    expect(combinedLabel(['Ada Lovelace', null, 'Engineer', ' ', undefined, 'Research'])).toBe('Ada Lovelace, Engineer, Research');
  });
});

describe('avatarColors', () => {
  const MAYA = '0190a5d2-0000-7000-8000-000000000001';

  it('sets initials on the Spectrum hue picked from the account ID, the same one the web uses', () => {
    const hue = initialsHueFor(MAYA);
    expect(avatarColors(colors.light, 'light', MAYA)).toEqual(initialsColors.light[hue]);
    expect(avatarColors(colors.dark, 'dark', MAYA)).toEqual(initialsColors.dark[hue]);
  });

  it('uses the theme\'s own shades of that hue in dark mode', () => {
    expect(avatarColors(colors.dark, 'dark', MAYA)).not.toEqual(avatarColors(colors.light, 'light', MAYA));
  });

  it('stays grey without an ID', () => {
    expect(avatarColors(colors.light, 'light', undefined)).toEqual({ background: colors.light.gray[200], content: colors.light.gray[800] });
    expect(avatarColors(colors.dark, 'dark', undefined)).toEqual({ background: colors.dark.gray[200], content: colors.dark.gray[800] });
  });
});

describe('listItemAccessibility', () => {
  it('makes a selectable row a checkbox with its state', () => {
    expect(listItemAccessibility({ selected: true, pressable: true })).toEqual({ role: 'checkbox', state: { checked: true, disabled: false } });
    expect(listItemAccessibility({ selected: false, disabled: true, pressable: true })).toEqual({ role: 'checkbox', state: { checked: false, disabled: true } });
  });

  it('makes a row that opens something a button, and leaves an information row without a role', () => {
    expect(listItemAccessibility({ pressable: true })).toEqual({ role: 'button', state: undefined });
    expect(listItemAccessibility({ pressable: false })).toEqual({ role: undefined, state: undefined });
  });
});
