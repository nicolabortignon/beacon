import { colors, typeRamp, typeRules } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import {
  BADGE_TEXT_STYLE,
  badgeBox,
  badgeColors,
  badgeContent,
  formatBadgeCount,
  tabBarBadgeOptions,
  unreadLabel,
} from './badgeModel';
import { buildTheme } from './themeModel';

const schemes = ['light', 'dark'] as const;
const theme = buildTheme('light', {}, { minTouchTarget: 44, systemMono: 'Menlo' });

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

describe('formatBadgeCount', () => {
  it('shows counts up to 99 as they are', () => {
    expect(formatBadgeCount(1)).toBe('1');
    expect(formatBadgeCount(9)).toBe('9');
    expect(formatBadgeCount(10)).toBe('10');
    expect(formatBadgeCount(99)).toBe('99');
  });

  it('shortens counts above 99 to "99+"', () => {
    expect(formatBadgeCount(100)).toBe('99+');
    expect(formatBadgeCount(12345)).toBe('99+');
  });

  it('shows nothing for zero, negative and fractional counts', () => {
    expect(formatBadgeCount(0)).toBeNull();
    expect(formatBadgeCount(-3)).toBeNull();
    expect(formatBadgeCount(2.5)).toBeNull();
    expect(formatBadgeCount(Number.NaN)).toBeNull();
    expect(formatBadgeCount(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('badgeContent', () => {
  it('is an indicator-only dot when there is no value', () => {
    expect(badgeContent(undefined)).toEqual({ text: null, shape: 'dot' });
    expect(badgeContent(null)).toEqual({ text: null, shape: 'dot' });
  });

  it('is a circle for one digit and a pill for two digits or "99+"', () => {
    expect(badgeContent(7)).toEqual({ text: '7', shape: 'circle' });
    expect(badgeContent(42)).toEqual({ text: '42', shape: 'pill' });
    expect(badgeContent(150)).toEqual({ text: '99+', shape: 'pill' });
  });

  it('hides the badge for a count with nothing to show', () => {
    expect(badgeContent(0)).toBeNull();
    expect(badgeContent(-1)).toBeNull();
    expect(badgeContent(1.5)).toBeNull();
  });
});

describe('badgeBox', () => {
  it('draws a dot and a circle as round as they are tall', () => {
    expect(badgeBox('dot')).toEqual({ height: 8, minWidth: 8, paddingHorizontal: 0, borderRadius: 4 });
    expect(badgeBox('circle')).toEqual({ height: 16, minWidth: 16, paddingHorizontal: 0, borderRadius: 8 });
  });

  it('pads a pill from its edge to the text, at the same height as the circle', () => {
    expect(badgeBox('pill')).toEqual({ height: 16, minWidth: 16, paddingHorizontal: 6, borderRadius: 8 });
  });

  it('fits a line of the badge text inside the circle', () => {
    expect(typeRamp.mobile[BADGE_TEXT_STYLE].lineHeight).toBeLessThanOrEqual(badgeBox('circle').height);
  });
});

describe('badge text', () => {
  it('is Geist Mono at 12px: mono at 12px and below, never under 11px', () => {
    const style = typeRamp.mobile[BADGE_TEXT_STYLE];
    expect(style.font).toBe('mono');
    expect(style.fontSize).toBe(12);
    expect(style.fontSize).toBeLessThanOrEqual(typeRules.monoMaximum);
    expect(style.fontSize).toBeGreaterThanOrEqual(typeRules.minimum);
  });
});

describe('badgeColors', () => {
  it('is white on the accent colour in both schemes', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(badgeColors(c)).toEqual({ background: c.accentBackground, content: c.staticWhite });
    }
  });

  it('keeps the count readable: at least 4.5:1 for 12px text, in both schemes', () => {
    for (const scheme of schemes) {
      const { background, content } = badgeColors(colors[scheme]);
      expect(contrast(background, content)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the dot visible on the page: at least 3:1 against the base and first layer, in both schemes', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(contrast(badgeColors(c).background, c.backgroundBase)).toBeGreaterThanOrEqual(3);
      expect(contrast(badgeColors(c).background, c.backgroundLayer1)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('unreadLabel', () => {
  it('adds the unread count to the label', () => {
    expect(unreadLabel('Chat', 3)).toBe('Chat, 3 unread');
    expect(unreadLabel('Notifications', 1)).toBe('Notifications, 1 unread');
  });

  it('says "99+" from 100, where the server stops counting, as the badge does', () => {
    expect(unreadLabel('Notifications', 99)).toBe('Notifications, 99 unread');
    expect(unreadLabel('Notifications', 100)).toBe('Notifications, 99+ unread');
  });

  it('is just the label when there is nothing unread', () => {
    expect(unreadLabel('Chat', 0)).toBe('Chat');
    expect(unreadLabel('Chat', -2)).toBe('Chat');
    expect(unreadLabel('Chat', 2.5)).toBe('Chat');
  });
});

describe('tabBarBadgeOptions', () => {
  it('shows the count on the accent colour, in Geist Mono 12, with the count in the label', () => {
    const options = tabBarBadgeOptions(theme, 'Chat', 3);
    expect(options.tabBarBadge).toBe('3');
    expect(options.tabBarAccessibilityLabel).toBe('Chat, 3 unread');
    expect(options.tabBarBadgeStyle).toMatchObject({
      backgroundColor: theme.colors.accentBackground,
      color: theme.colors.staticWhite,
      fontFamily: 'Menlo',
      fontWeight: '500',
      fontSize: 12,
      lineHeight: 16,
      height: 16,
      minWidth: 16,
      borderRadius: 8,
      paddingHorizontal: 0,
    });
  });

  it('uses the bundled Geist Mono when it loaded', () => {
    const withFonts = buildTheme('dark', { mono: { 500: 'GeistMono-Medium' } }, { minTouchTarget: 48, systemMono: 'monospace' });
    const style = tabBarBadgeOptions(withFonts, 'Chat', 3).tabBarBadgeStyle;
    expect(style.fontFamily).toBe('GeistMono-Medium');
    expect(style.backgroundColor).toBe(withFonts.colors.accentBackground);
  });

  it('shows "99+" in a pill at the server’s cap, and says it too', () => {
    const options = tabBarBadgeOptions(theme, 'Notifications', 100);
    expect(options.tabBarBadge).toBe('99+');
    expect(options.tabBarBadgeStyle.paddingHorizontal).toBe(6);
    expect(options.tabBarAccessibilityLabel).toBe('Notifications, 99+ unread');
  });

  it('shows no badge, and leaves the tab bar its own label, when nothing is unread', () => {
    const options = tabBarBadgeOptions(theme, 'Chat', 0, { index: 2, of: 5, os: 'ios' });
    expect(options).not.toHaveProperty('tabBarBadge');
    expect(options).not.toHaveProperty('tabBarAccessibilityLabel');
  });

  it('keeps "tab, 3 of 5" on iOS, which the tab bar adds only to labels it builds itself', () => {
    expect(tabBarBadgeOptions(theme, 'Chat', 3, { index: 2, of: 5, os: 'ios' }).tabBarAccessibilityLabel).toBe(
      'Chat, 3 unread, tab, 3 of 5',
    );
  });

  it('adds no position on Android, where the tab role already says it', () => {
    expect(tabBarBadgeOptions(theme, 'Chat', 3, { index: 2, of: 5, os: 'android' }).tabBarAccessibilityLabel).toBe('Chat, 3 unread');
  });
});
