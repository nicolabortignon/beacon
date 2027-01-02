import { colors, initialsColors, initialsHueFor } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import {
  avatarColors,
  avatarFontSize,
  avatarGlyphSize,
  avatarInitials,
  combinedLabel,
  initials,
  initialsForSize,
  listItemAccessibility,
  personInitials,
  statusColors,
  statusGlyph,
  type StatusVariant,
} from './componentModel';
import componentModelSource from './componentModel.ts?raw';

describe('personInitials', () => {
  it('takes the first letters of the first and last words', () => {
    expect(personInitials('Ada Lovelace')).toBe('AL');
    expect(personInitials('  ada   byron lovelace ')).toBe('AL');
    expect(personInitials('Ana María de la Cruz')).toBe('AC');
    expect(personInitials('Ada')).toBe('A');
  });

  it('counts accented and other Latin-script letters as Latin', () => {
    expect(personInitials('élodie durand')).toBe('ÉD');
    expect(personInitials('e\u0301lodie')).toBe('É');
    expect(personInitials('Łukasz Żuk')).toBe('ŁŻ');
    expect(personInitials('Nguyễn Văn An')).toBe('NA');
    expect(personInitials('Nguyễn')).toBe('N');
    expect(personInitials('Nguye\u0302\u0303n')).toBe('N');
    expect(personInitials('ɓello ɗanjuma')).toBe('ƁƊ');
    expect(personInitials('Ɛfua Sutherland')).toBe('ƐS');
    expect(personInitials('Ｍａｙａ')).toBe('Ｍ');
  });

  it('gives no initials for a name without Latin letters, so the avatar shows a generic person', () => {
    expect(personInitials('李小龍')).toBeNull();
    expect(personInitials('Ἀλέξανδρος')).toBeNull();
    expect(personInitials('Νίκος Παπαδόπουλος')).toBeNull();
    expect(personInitials('Александр Пушкин')).toBeNull();
    expect(personInitials('محمد علي')).toBeNull();
    expect(personInitials('🦊')).toBeNull();
    expect(personInitials('🦊 🐻')).toBeNull();
    expect(personInitials('   ')).toBeNull();
    expect(personInitials('1️⃣ 🇮🇹')).toBeNull();
    expect(personInitials('× ÷ ©')).toBeNull();
  });

  it('skips words that start with another script, or have no letters', () => {
    expect(personInitials('😀 Smile')).toBe('S');
    expect(personInitials('Maya 李')).toBe('M');
    expect(personInitials('(Maya) Lindqvist')).toBe('ML');
    expect(personInitials('“Maya” «Lindqvist»')).toBe('ML');
    expect(personInitials('¿ana? 🇮🇹maya')).toBe('AM');
    expect(personInitials('Иван Smith')).toBe('S');
    expect(personInitials('Smith Ἀλέξανδρος')).toBe('S');
  });

  // Node's regular expressions know Unicode property escapes, so the cases above would pass with
  // them; Hermes, the app's engine, may not. The check spells Latin out as code-point ranges instead.
  it('uses no Unicode property escapes', () => {
    expect(componentModelSource).not.toMatch(/\\[pP]\{/);
  });
});

describe('avatarGlyphSize', () => {
  it('fills about 60% of the circle, like the web', () => {
    expect(avatarGlyphSize(32)).toBe(19);
    expect(avatarGlyphSize(44)).toBe(26);
    expect(avatarGlyphSize(88)).toBe(53);
  });
});

describe('initials (group tiles)', () => {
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

describe('avatarInitials', () => {
  it('shows a person’s Latin initials, only the first below 28', () => {
    expect(avatarInitials('Ada Lovelace', 44)).toBe('AL');
    expect(avatarInitials('Ada Lovelace', 28)).toBe('AL');
    expect(avatarInitials('Ada Lovelace', 24)).toBe('A');
    expect(avatarInitials('élodie durand', 16)).toBe('É');
  });

  it('shows the generic person for a name without Latin letters, however small the avatar', () => {
    for (const size of [16, 20, 24]) {
      expect(avatarInitials('李小龍', size)).toBeNull();
      expect(avatarInitials('Александр Пушкин', size)).toBeNull();
    }
    expect(avatarInitials('李小龍', 44)).toBeNull();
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
