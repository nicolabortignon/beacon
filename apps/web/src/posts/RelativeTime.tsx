import {Tooltip, TooltipTrigger} from '@react-spectrum/s2';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useEffect, useState} from 'react';
import {Link} from 'react-aria-components';
import {formatDateTime, formatRelativeTime} from '../lib/format';
import type {PostHref} from '../lib/links';

/** The current time, updated every minute, so relative times stay true while a page is open. */
function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

// Metadata: Geist Mono at a fixed 12px.
export const metadata = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700'
});

// S2's Link sets its own font when standalone, so metadata links are React Aria links styled here.
const metadataLink = style({
  ...focusRing(),
  borderRadius: 'sm',
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: {default: 'gray-700', isHovered: 'gray-900', forcedColors: 'LinkText'},
  textDecoration: {default: 'none', isHovered: 'underline', isFocusVisible: 'underline'}
});

/**
 * When a post was written, relative ("3 hours ago"), linking to the post itself. Hovering or
 * focusing it shows the absolute date and time, which screen readers announce as its
 * description.
 */
export function RelativeTime({iso, href}: {iso: string; href: PostHref}) {
  const now = useNow();
  return (
    <TooltipTrigger placement="bottom">
      <Link href={href} className={renderProps => metadataLink(renderProps)}>
        <time dateTime={iso}>{formatRelativeTime(iso, now)}</time>
      </Link>
      <Tooltip>{formatDateTime(iso)}</Tooltip>
    </TooltipTrigger>
  );
}
