import BellIcon from '@react-spectrum/s2/icons/Bell';
import {baseColor, css, focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {Link} from 'react-aria-components';
import {hitArea} from './hitArea' with {type: 'macro'};
import {UnreadBadge, unreadLabel} from './unread';

// A quiet icon button's look (S2's ActionButton at size M), as a link. Being on the notifications
// page shows as a grey fill: selection in Beacon is grey, never accent blue.
const link = style({
  ...focusRing(),
  // For the badge, and the box the hit area is centred on.
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  size: 32,
  borderRadius: 'lg',
  color: {
    default: baseColor('neutral'),
    forcedColors: 'LinkText'
  },
  backgroundColor: {
    default: 'transparent',
    isHovered: 'gray-100',
    isPressed: 'gray-200',
    isCurrent: 'gray-200',
    forcedColors: 'transparent'
  },
  '--iconPrimary': {
    type: 'fill',
    value: 'currentColor'
  },
  transition: 'default'
});

// 32px square, and 40px on touch screens like S2's own buttons; what can be pressed there is 44px,
// Beacon's size for custom controls on touch screens (ui/hitArea.ts). The account button is 8px
// away and grows by 2px too, so the two stay apart.
const target = css(hitArea(24, 44));

// Over the bell's top end corner.
const badgePlace = style({
  position: 'absolute',
  top: 0,
  insetStart: 16,
  display: 'flex'
});

interface NotificationsLinkProps {
  /** Unread notifications, shown as a badge; none at 0. */
  count: number;
  /** Whether the notifications page is the one on screen. */
  isCurrent: boolean;
}

/**
 * The header's way to the notifications page on wide screens, where the side navigation has no
 * Notifications item: a bell with the unread count. Its name says the count ("Notifications,
 * 3 unread"), and on the notifications page it's marked as the current page.
 */
export function NotificationsLink({count, isCurrent}: NotificationsLinkProps) {
  return (
    <Link
      href="/notifications"
      aria-label={unreadLabel('Notifications', count)}
      aria-current={isCurrent ? 'page' : undefined}
      className={renderProps => `${link(renderProps)} ${target}`}>
      <BellIcon />
      <UnreadBadge count={count} className={badgePlace} />
    </Link>
  );
}
