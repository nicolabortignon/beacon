import type {Announcement} from '@beacon/core';
import {StatusLight} from '@react-spectrum/s2';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};

// What the announcement pages (the report and the list in Admin) share. Metadata and times are
// Geist Mono at a fixed 12px; everything people read or press as words is Switzer at 14px and up.

/** Metadata text, breaking anywhere rather than widening the page. */
export const metadata = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700',
  margin: 0,
  overflowWrap: 'anywhere'
});

/** A line of metadata parts ("Maya · Everyone · 2 hours ago") that wraps between parts. */
export const metadataLine = style({
  display: 'flex',
  flexWrap: 'wrap',
  columnGap: 4,
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700',
  margin: 0,
  overflowWrap: 'anywhere'
});

/** A time at the end of a row, kept on one line. */
export const rowTime = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700',
  flexShrink: 0,
  whiteSpace: 'nowrap'
});

/** A title that links somewhere. S2's Link sets its own font when standalone, so it's styled here. */
export const titleLink = style({
  ...focusRing(),
  borderRadius: 'sm',
  color: {default: 'heading', forcedColors: 'LinkText'},
  textDecoration: {default: 'none', isHovered: 'underline', isFocusVisible: 'underline'}
});

/** Live or Ended. */
export function AnnouncementStatus({endedAt}: Pick<Announcement, 'endedAt'>) {
  return (
    <StatusLight variant={endedAt ? 'neutral' : 'positive'}>
      {endedAt ? 'Ended' : 'Live'}
    </StatusLight>
  );
}

/**
 * The words for acknowledging, or for dismissing when it doesn't ask to be acknowledged:
 * "Acknowledged" and "acknowledged", or "Dismissed" and "dismissed".
 */
export function acknowledgementWords({
  requiresAcknowledgement
}: Pick<Announcement, 'requiresAcknowledgement'>): {done: string; verb: string} {
  return requiresAcknowledgement
    ? {done: 'Acknowledged', verb: 'acknowledged'}
    : {done: 'Dismissed', verb: 'dismissed'};
}
