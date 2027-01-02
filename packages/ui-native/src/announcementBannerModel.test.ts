import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import {
  ACKNOWLEDGE_VARIANT,
  ANNOUNCEMENT_KIND_VARIANT,
  acknowledgeLabel,
  announcementActionLabel,
  announcementDoneMessage,
  announcementLabel,
  announcementMeta,
} from './announcementBannerModel';
import { buttonColors } from './buttonStyle';
import { statusColors } from './componentModel';

// WCAG 2.x contrast ratio of two `rgb(r, g, b)` colours.
function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/\d+/g) ?? []).map((part) => {
    const s = Number(part) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

const closure = {
  title: 'Office closed on Friday',
  authorName: 'Ada Lovelace',
  groupName: 'Facilities',
  time: '5 minutes ago',
  excerpt: 'The building is shut for maintenance; please work from home.',
};

describe('announcementMeta', () => {
  it('joins the author, group and time with middle dots', () => {
    expect(announcementMeta('Ada Lovelace', 'Facilities', '5 minutes ago')).toBe('Ada Lovelace · Facilities · 5 minutes ago');
  });

  it('leaves out a missing or blank group', () => {
    expect(announcementMeta('Ada Lovelace', undefined, '5 minutes ago')).toBe('Ada Lovelace · 5 minutes ago');
    expect(announcementMeta('Ada Lovelace', ' ', '5 minutes ago')).toBe('Ada Lovelace · 5 minutes ago');
  });
});

describe('announcementLabel', () => {
  it('reads the banner in order: what it is, the title, the meta line, the excerpt', () => {
    expect(announcementLabel(closure)).toBe(
      'Announcement, Office closed on Friday, Ada Lovelace, Facilities, 5 minutes ago, The building is shut for maintenance; please work from home.',
    );
  });

  it('skips a missing group', () => {
    expect(announcementLabel({ ...closure, groupName: null })).toBe(
      'Announcement, Office closed on Friday, Ada Lovelace, 5 minutes ago, The building is shut for maintenance; please work from home.',
    );
  });
});

describe('acknowledgeLabel', () => {
  it('starts with the visible label, then names the announcement, so several banners stay distinct', () => {
    expect(acknowledgeLabel('Office closed on Friday')).toBe('Acknowledge, Office closed on Friday');
  });
});

describe('dismissing instead of acknowledging', () => {
  it('labels the button Dismiss for an announcement that doesn\'t ask to be acknowledged', () => {
    expect(announcementActionLabel(true)).toBe('Acknowledge');
    expect(announcementActionLabel(false)).toBe('Dismiss');
  });

  it('names the announcement after Dismiss too', () => {
    expect(acknowledgeLabel('Office closed on Friday', false)).toBe('Dismiss, Office closed on Friday');
  });

  it('gives the screen the right words to announce once it has gone', () => {
    expect(announcementDoneMessage(true)).toBe('Announcement acknowledged');
    expect(announcementDoneMessage(false)).toBe('Announcement dismissed');
  });
});

describe('ANNOUNCEMENT_KIND_VARIANT', () => {
  it('labels the kind with a neutral badge, as the web does: a category, not a status, and never blue', () => {
    expect(ANNOUNCEMENT_KIND_VARIANT).toBe('neutral');
  });

  it('keeps the 12px label readable on the badge: at least 4.5:1, in both schemes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const { subtleBackground, content } = statusColors(colors[scheme], ANNOUNCEMENT_KIND_VARIANT);
      expect(contrast(subtleBackground, content)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('ACKNOWLEDGE_VARIANT', () => {
  it('never uses the accent colour, which is kept for the one high-emphasis action on a screen', () => {
    expect(ACKNOWLEDGE_VARIANT).not.toBe('accent');
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      const accents = [c.accentBackground, c.accentBackgroundDown, c.accentContent, c.accentContentDown];
      for (const pressed of [false, true]) {
        const button = buttonColors(c, ACKNOWLEDGE_VARIANT, 'fill', { pressed, disabled: false });
        for (const colour of Object.values(button)) expect(accents).not.toContain(colour);
      }
    }
  });
});
