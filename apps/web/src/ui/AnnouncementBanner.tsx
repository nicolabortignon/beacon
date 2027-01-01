import {Button} from '@react-spectrum/s2';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import {Link, type LinkProps} from 'react-aria-components';
import {PAGE_HEADING_ID} from '../app/PageHeading';
import {formatRelativeTime} from '../lib/format';

/** An announcement, as its banner shows it. Plain props: the banner knows nothing of the API. */
export interface Announcement {
  id: string;
  title: string;
  authorName: string;
  /** The group it was posted in, if any. */
  groupName?: string;
  /** When it was published (ISO 8601). */
  publishedAt: string;
  /** Plain text from the announcement, shown on at most three lines. */
  excerpt: string;
  /** The full announcement post. */
  href: NonNullable<LinkProps['href']>;
}

export type AnnouncementBannerProps = Announcement & {
  onAcknowledge: () => void;
  /** While the acknowledgement is on its way: Acknowledge shows progress and can't be pressed. */
  isAcknowledging?: boolean;
};

/** The current time, updated every minute, so relative times stay true while a page is open. */
function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

// On layer 1, set back from the posts on layer 2 around it. Focusable from script only (after
// the banner before it is acknowledged), with a focus ring then.
const banner = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 16,
  borderRadius: 'lg',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  backgroundColor: 'layer-1',
  outlineStyle: {default: 'none', ':focus-visible': 'solid'},
  outlineWidth: 2,
  outlineOffset: 2,
  outlineColor: 'focus-ring'
});

const header = style({display: 'flex', flexDirection: 'column', gap: 4});

// Metadata: Geist Mono at a fixed 12px.
const metadata = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700',
  margin: 0
});

const metaLine = style({
  display: 'flex',
  flexWrap: 'wrap',
  columnGap: 4,
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700',
  margin: 0
});

const title = style({font: 'title-lg', color: 'heading', margin: 0, overflowWrap: 'anywhere'});

// S2's Link sets its own font when standalone, so the title is a React Aria link styled here.
const titleLink = style({
  ...focusRing(),
  borderRadius: 'sm',
  color: {default: 'heading', forcedColors: 'LinkText'},
  textDecoration: {default: 'none', isHovered: 'underline', isFocusVisible: 'underline'}
});

const excerptText = style({font: 'body', margin: 0, lineClamp: 3, overflowWrap: 'anywhere'});

/**
 * An announcement pinned above the feed until the reader acknowledges it: an "Announcement"
 * label, the title (the one link, to the full post), who posted it, where and when, the start of
 * what it says, and Acknowledge. Acknowledge is not an accent button: the page has its own.
 */
export function AnnouncementBanner({
  id,
  title: titleText,
  authorName,
  groupName,
  publishedAt,
  excerpt,
  href,
  onAcknowledge,
  isAcknowledging = false
}: AnnouncementBannerProps) {
  const titleId = useId();
  const excerptId = useId();
  const now = useNow();
  return (
    <article
      aria-labelledby={titleId}
      aria-describedby={excerptId}
      tabIndex={-1}
      data-announcement-id={id}
      className={banner}>
      <div className={header}>
        <p className={metadata}>Announcement</p>
        <h2 id={titleId} className={title}>
          <Link href={href} className={renderProps => titleLink(renderProps)}>
            {titleText}
          </Link>
        </h2>
        <p className={metaLine}>
          <span>{authorName}</span>
          {groupName && (
            <>
              <span aria-hidden="true">·</span>
              <span>{groupName}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <time dateTime={publishedAt}>{formatRelativeTime(publishedAt, now)}</time>
        </p>
      </div>
      <p id={excerptId} className={excerptText}>
        {excerpt}
      </p>
      <Button
        variant="secondary"
        isPending={isAcknowledging}
        onPress={onAcknowledge}
        aria-describedby={titleId}
        styles={style({alignSelf: 'start'})}>
        Acknowledge
      </Button>
    </article>
  );
}

export interface AnnouncementStripProps {
  /** In the order to show them. */
  announcements: readonly Announcement[];
  onAcknowledge: (id: string) => void;
  /** Announcements whose acknowledgement is on its way. */
  acknowledgingIds?: ReadonlySet<string>;
}

const strip = style({display: 'flex', flexDirection: 'column', gap: 12});

const visuallyHidden = style({
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap'
});

/** Whether focus left with a removed element, rather than going where the reader chose. */
function focusWasLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
}

/**
 * Where focus goes when the banner `goneId` has left: the banner that followed it, else the one
 * before it, else (none left) the page heading.
 */
function focusTargetAfter(
  shown: readonly Announcement[],
  goneId: string,
  remaining: ReadonlySet<string>,
  section: HTMLElement | null
): HTMLElement | null {
  const index = shown.findIndex(announcement => announcement.id === goneId);
  const isLeft = (announcement: Announcement) => remaining.has(announcement.id);
  const neighbour =
    shown.slice(index + 1).find(isLeft) ?? shown.slice(0, Math.max(index, 0)).findLast(isLeft);
  if (!neighbour) return document.getElementById(PAGE_HEADING_ID);
  const banners = section?.querySelectorAll<HTMLElement>('[data-announcement-id]') ?? [];
  return [...banners].find(element => element.dataset.announcementId === neighbour.id) ?? null;
}

interface Message {
  /** A new one for each message, so saying the same words again is still announced. */
  key: number;
  text: string;
}

// TODO(Aston): the shared polite announcer. Until then, this one stays mounted (empty, and out of
// sight) whether or not there are announcements, so screen readers are already watching it.
function PoliteAnnouncer({message}: {message: Message | null}) {
  return (
    <div aria-live="polite" className={visuallyHidden}>
      {message && <span key={message.key}>{message.text}</span>}
    </div>
  );
}

/**
 * The announcements pinned at the top of the home feed, in the order given, until each is
 * acknowledged. Nothing shows when there are none.
 *
 * When a banner leaves after the reader acknowledged it here, screen readers hear "Announcement
 * acknowledged". If focus was on it (on its Acknowledge, as pressing leaves it), focus moves to
 * the next banner, or the previous one if it was the last, or the page heading if none are left.
 */
export function AnnouncementStrip({
  announcements,
  onAcknowledge,
  acknowledgingIds
}: AnnouncementStripProps) {
  const section = useRef<HTMLElement>(null);
  // The announcements as last rendered, to find a gone banner's neighbours.
  const shown = useRef(announcements);
  // Acknowledged here and not gone yet.
  const acknowledged = useRef(new Set<string>());
  // The banner whose Acknowledge was pressed last, which has focus unless the reader moved on.
  const focusOwner = useRef<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);

  // A layout effect: the gone banner is already out of the DOM, and focus moves before paint.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = announcements;
    const remaining = new Set(announcements.map(announcement => announcement.id));
    const gone = [...acknowledged.current].filter(id => !remaining.has(id));
    if (gone.length === 0) return;
    for (const id of gone) acknowledged.current.delete(id);

    const owner = focusOwner.current;
    if (owner !== null && !remaining.has(owner)) {
      focusOwner.current = null;
      if (focusWasLost()) focusTargetAfter(before, owner, remaining, section.current)?.focus();
    }
    setMessage(previous => ({key: (previous?.key ?? 0) + 1, text: 'Announcement acknowledged'}));
  }, [announcements]);

  return (
    <>
      {announcements.length > 0 && (
        <section ref={section} aria-label="Announcements" className={strip}>
          {announcements.map(announcement => (
            <AnnouncementBanner
              key={announcement.id}
              {...announcement}
              isAcknowledging={acknowledgingIds?.has(announcement.id) ?? false}
              onAcknowledge={() => {
                acknowledged.current.add(announcement.id);
                focusOwner.current = announcement.id;
                onAcknowledge(announcement.id);
              }}
            />
          ))}
        </section>
      )}
      <PoliteAnnouncer message={message} />
    </>
  );
}
