import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { avatarFontSize, combinedLabel, initials, statusColors } from './componentModel';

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

describe('combinedLabel', () => {
  it('joins the visible lines and skips empty ones', () => {
    expect(combinedLabel(['Ada Lovelace', null, 'Engineer', ' ', undefined, 'Research'])).toBe('Ada Lovelace, Engineer, Research');
  });
});
