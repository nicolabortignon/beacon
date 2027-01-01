import {baseColor, focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode} from 'react';
import {Link, type LinkProps} from 'react-aria-components';
import {LabelWithUnread, UnreadBadge} from './unread';

export interface TabBarItem {
  /** Identifies the item for `selectedId`. */
  id: string;
  href: NonNullable<LinkProps['href']>;
  label: string;
  /** An S2 icon. It takes the label's colour and is hidden from screen readers. */
  icon: ReactNode;
  /** How many unread things the item leads to, shown as a badge on its icon; none at 0. */
  badge?: number;
}

interface TabBarProps {
  /** Names the navigation landmark. */
  'aria-label': string;
  items: readonly TabBarItem[];
  /** The item the page on screen belongs to, or null for a page that belongs to none. */
  selectedId: string | null;
}

// Where the bar sits (e.g. sticky along the bottom) is up to the layout around it.
const bar = style({
  backgroundColor: 'layer-1',
  borderStyle: 'solid',
  borderColor: 'gray-200',
  borderTopWidth: 1,
  borderBottomWidth: 0,
  borderStartWidth: 0,
  borderEndWidth: 0
});

// Five tabs need about 260px. On anything narrower (a small phone at a large zoom), the bar
// scrolls sideways inside itself rather than making the whole page wider.
const list = style({
  display: 'flex',
  overflowX: 'auto',
  margin: 0,
  padding: 0
});

// Tabs share the width equally while every label fits. A label that needs more (Notifications on
// a narrow phone) keeps its full width, and the other tabs share what's left.
const item = style({
  display: 'flex',
  flexGrow: 1,
  flexBasis: 0,
  minWidth: 'max'
});

// At least 48px tall, the touch target for phones. Selection is grey, as everywhere in Beacon:
// the label turns strong and bold, and a bar appears above the icon.
const link = style({
  ...focusRing(),
  outlineOffset: -2,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 4,
  flexGrow: 1,
  minHeight: 48,
  paddingX: 4,
  paddingBottom: 8,
  boxSizing: 'border-box',
  borderRadius: 'default',
  textDecoration: 'none',
  color: {
    default: baseColor('neutral-subdued'),
    isCurrent: baseColor('neutral'),
    forcedColors: 'LinkText'
  },
  '--iconPrimary': {
    type: 'fill',
    value: 'currentColor'
  },
  transition: 'default'
});

// Up to 32px wide, but never what sets a tab's width: its label does.
const indicator = style<{isCurrent: boolean; isHovered: boolean}>({
  width: 'full',
  maxWidth: 32,
  height: '[2px]',
  marginBottom: 4,
  borderBottomRadius: 'full',
  backgroundColor: {
    default: 'transparent',
    isHovered: 'gray-400',
    isCurrent: 'gray-800',
    forcedColors: {
      default: 'transparent',
      isCurrent: 'Highlight'
    }
  }
});

// The badge hangs off the icon's top end corner, over the space beside it.
const iconWithBadge = style({
  position: 'relative',
  display: 'flex'
});

const badgePlace = style({
  position: 'absolute',
  top: '[-6px]',
  insetStart: 12,
  display: 'flex'
});

// Geist Mono at 12px, the native tab bar's label style. Bold keeps the same width in a monospaced
// face, so selecting a tab doesn't shift its neighbours.
const label = style<{isCurrent: boolean}>({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  fontWeight: {
    default: 'medium',
    isCurrent: 'bold'
  },
  whiteSpace: 'nowrap'
});

/**
 * The main navigation on narrow screens: a bar of icon-and-label links along the bottom, like a
 * phone app's tab bar. The items are links between pages, not ARIA tabs, so the current one is
 * marked `aria-current="page"`. An item with unread things has a badge, and its name says how many
 * ("Chat, 3 unread"). Links navigate through the nearest React Aria RouterProvider.
 */
export function TabBar({'aria-label': ariaLabel, items, selectedId}: TabBarProps) {
  return (
    <nav aria-label={ariaLabel} className={bar}>
      <ul className={list}>
        {items.map(({id, href, label: text, icon, badge = 0}) => (
          <li key={id} className={item}>
            <Link
              href={href}
              aria-current={id === selectedId ? 'page' : undefined}
              className={renderProps => link(renderProps)}>
              {({isCurrent, isHovered}) => (
                <>
                  <span aria-hidden className={indicator({isCurrent, isHovered})} />
                  <span className={iconWithBadge}>
                    {icon}
                    <UnreadBadge count={badge} className={badgePlace} />
                  </span>
                  <span className={label({isCurrent})}>
                    <LabelWithUnread label={text} count={badge} />
                  </span>
                </>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
