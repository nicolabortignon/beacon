// Pure NotificationBadge logic and the tab bar badge helper (no React Native runtime imports, so it
// can be unit-tested in Node). Mirrors S2 web's NotificationBadge.

import type { ColorPalette, TypeStyleName } from '@beacon/tokens';
import type { TextStyle } from 'react-native';
import { segmentPosition } from './segmentedControlModel';
import type { Theme } from './themeModel';

/** Counts above this show as "99+". */
const MAX_SHOWN = 99;

/** The badge's count: Geist Mono 12 Medium, as for other counters. */
export const BADGE_TEXT_STYLE: TypeStyleName = 'metaStrong';

/**
 * The count as the badge shows it: up to 99 as it is, "99+" above. Null (no badge) for zero,
 * negative and fractional counts; S2 web throws for those, but here a count of zero just hides the
 * badge, so callers can pass counts straight through.
 */
export function formatBadgeCount(count: number): string | null {
  if (!Number.isInteger(count) || count <= 0) return null;
  return count > MAX_SHOWN ? `${MAX_SHOWN}+` : String(count);
}

export type BadgeShape = 'dot' | 'circle' | 'pill';

export interface BadgeContent {
  /** The text inside the badge; null for the indicator-only dot. */
  readonly text: string | null;
  readonly shape: BadgeShape;
}

/**
 * What a badge shows: an indicator-only dot without a value, a circle for one digit, a pill for two
 * digits or "99+". Null when there's nothing to show.
 */
export function badgeContent(value: number | null | undefined): BadgeContent | null {
  if (value === undefined || value === null) return { text: null, shape: 'dot' };
  const text = formatBadgeCount(value);
  if (text === null) return null;
  return { text, shape: text.length === 1 ? 'circle' : 'pill' };
}

export interface BadgeBox {
  readonly height: number;
  readonly minWidth: number;
  readonly paddingHorizontal: number;
  readonly borderRadius: number;
}

// S2's large badge, whose 12px text sits in a 16px circle; its indicator-only dot is 8px. A pill is
// padded edge-to-text (3/8 of its height). The sizes are fixed, like the platforms' own badges.
const BADGE_HEIGHT = 16;
const DOT_SIZE = 8;
const EDGE_TO_TEXT = (BADGE_HEIGHT * 3) / 8;

export function badgeBox(shape: BadgeShape): BadgeBox {
  switch (shape) {
    case 'dot':
      return { height: DOT_SIZE, minWidth: DOT_SIZE, paddingHorizontal: 0, borderRadius: DOT_SIZE / 2 };
    case 'circle':
      return { height: BADGE_HEIGHT, minWidth: BADGE_HEIGHT, paddingHorizontal: 0, borderRadius: BADGE_HEIGHT / 2 };
    case 'pill':
      return { height: BADGE_HEIGHT, minWidth: BADGE_HEIGHT, paddingHorizontal: EDGE_TO_TEXT, borderRadius: BADGE_HEIGHT / 2 };
  }
}

export interface BadgeColors {
  readonly background: string;
  readonly content: string;
}

/** S2's notification badge: white text on the accent colour. */
export function badgeColors(c: ColorPalette): BadgeColors {
  return { background: c.accentBackground, content: c.staticWhite };
}

/**
 * A label with its unread count, for the element the badge belongs to: "Chat, 3 unread", and
 * "Notifications, 99+ unread" above 99, as the badge shows it. The server stops counting at 100,
 * which means "more than 99". Just `label` when nothing is unread.
 */
export function unreadLabel(label: string, count: number): string {
  const shown = formatBadgeCount(count);
  return shown === null ? label : `${label}, ${shown} unread`;
}

/** Where a tab sits in the tab bar, and the platform (`Platform.OS`). */
export interface TabPosition {
  /** Zero-based. */
  readonly index: number;
  /** How many tabs there are. */
  readonly of: number;
  readonly os: string;
}

/**
 * Options for an Expo Router `Tabs.Screen` (React Navigation's bottom tabs), typed structurally so
 * this package needn't depend on either.
 */
export interface TabBarBadgeOptions {
  /** Left out when nothing is unread, which hides the badge. */
  tabBarBadge?: string;
  tabBarBadgeStyle: TextStyle;
  /** Left out when nothing is unread, so the tab bar keeps the label it builds itself. */
  tabBarAccessibilityLabel?: string;
}

/**
 * The unread count as a tab bar badge, in Beacon's style: the notification badge's colours and
 * geometry, and Geist Mono 12 in place of the tab bar's 13px system font. The tab's accessible label
 * says the count as the badge shows it: "Chat, 3 unread", or "99+" from 100 (see unreadLabel).
 *
 * On iOS the tab bar labels each tab "Chat, tab, 3 of 5", but only when it builds the label itself;
 * pass `position` so a label with a count keeps that ending. Spread the result into the options in
 * `apps/mobile/src/app/(tabs)/_layout.tsx`:
 *
 * ```tsx
 * {TABS.map(({ name, title, icon }, index) => (
 *   <Tabs.Screen
 *     key={name}
 *     name={name}
 *     options={{
 *       title,
 *       tabBarIcon: ({ color, focused }) => <Icon name={icon} color={color} filled={focused} />,
 *       ...tabBarBadgeOptions(theme, title, unread[name] ?? 0, { index, of: TABS.length, os: Platform.OS }),
 *     }}
 *   />
 * ))}
 * ```
 */
export function tabBarBadgeOptions(
  theme: Pick<Theme, 'colors' | 'textStyle'>,
  title: string,
  count: number,
  position?: TabPosition,
): TabBarBadgeOptions {
  const text = formatBadgeCount(count);
  const box = badgeBox(text !== null && text.length > 1 ? 'pill' : 'circle');
  const { background, content } = badgeColors(theme.colors);
  const { fontFamily, fontWeight, fontSize } = theme.textStyle(BADGE_TEXT_STYLE);
  const tabBarBadgeStyle: TextStyle = {
    ...box,
    backgroundColor: background,
    color: content,
    fontFamily,
    fontWeight,
    fontSize,
    // One line, centred in the badge; Android's extra font padding would push it off centre.
    lineHeight: box.height,
    includeFontPadding: false,
    textAlignVertical: 'center',
  };
  if (text === null) return { tabBarBadgeStyle };
  const label = unreadLabel(title, count);
  return {
    tabBarBadge: text,
    tabBarBadgeStyle,
    tabBarAccessibilityLabel: position?.os === 'ios' ? `${label}, ${segmentPosition(position.index, position.of)}` : label,
  };
}
