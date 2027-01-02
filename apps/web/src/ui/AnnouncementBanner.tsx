import {Badge, Button} from '@react-spectrum/s2';
import {css, focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useId, useLayoutEffect, useRef} from 'react';
import {Link, type LinkProps} from 'react-aria-components';
import {PAGE_HEADING_ID} from '../app/PageHeading';
import {formatRelativeTime} from '../lib/format';
import {announce} from './announce';
import {hitArea} from './hitArea' with {type: 'macro'};
import {metaFont} from './meta' with {type: 'macro'};
import {useNow} from './useNow';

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
  /** Whether it asks to be acknowledged (the default). When false, the reader dismisses it. */
  requiresAcknowledgement?: boolean;
  /** Whether the reader can acknowledge or dismiss it (the default); not their own announcement. */
  canAcknowledge?: boolean;
}

export type AnnouncementBannerProps = Announcement & {
  onAcknowledge: () => void;
  /** While the acknowledgement is on its way: Acknowledge shows progress and can't be pressed. */
  isAcknowledging?: boolean;
};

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
const metaLine = style({
  display: 'flex',
  flexWrap: 'wrap',
  columnGap: 4,
  ...metaFont(),
  color: 'gray-700',
  margin: 0
});

const title = style({font: 'title-lg', color: 'heading', margin: 0, overflowWrap: 'anywhere'});

// S2's Link sets its own font when standalone, so the title is a React Aria link styled here.
const titleLink = style({
  ...focusRing(),
  // The box the hit area is centred on.
  position: 'relative',
  borderRadius: 'sm',
  color: {default: 'heading', forcedColors: 'LinkText'},
  textDecoration: {default: 'none', isHovered: 'underline', isFocusVisible: 'underline'}
});

// A title-lg line is 23.4px, so what can be pressed is made at least 24px square, and 44px on touch
// screens (ui/hitArea.ts). The badge above and the metadata below are 4px away, and neither can be
// pressed; a title that wraps is tall enough already.
const titleTarget = css(hitArea(24, 44));

const excerptText = style({font: 'body', margin: 0, lineClamp: 3, overflowWrap: 'anywhere'});

/**
 * An announcement pinned above the feed until the reader acknowledges it: an "Announcement"
 * badge, the title (the one link, to the full post), who posted it, where and when, the start of
 * what it says, and Acknowledge (Dismiss when it doesn't ask to be acknowledged; no button on the
 * reader's own). It's S2's primary (neutral) button, never the accent:
 * the page has its own accent action.
 *
 * A custom container (playbook §5.2):
 * - **S2 gap.** S2 1.9.0's `Card` can't take the focus management the banner needs. A standalone
 *   `Card` renders a plain `div` that takes no `tabIndex` and no role, so it can't be the `article`
 *   the strip below moves focus to when the banner before it goes; it's also a preview, 112–400px
 *   wide. A `Card href` is a link, which mustn't contain the Acknowledge button.
 * - **Composes.** S2 `Badge` (`neutral`, `subtle`, size `M`) for the kind, S2 `Button` for
 *   Acknowledge, and a React Aria `Link` for the title (S2's standalone `Link` sets its own font).
 * - **Tokens.** `layer-1` with a 1px `gray-200` border (one separation method), `lg` radius, 16
 *   padding, gaps of 12 and 4; `title-lg` title, `body` excerpt, the meta line in Geist Mono 12/16
 *   `gray-700` (Beacon's meta rule); a `focus-ring` outline.
 * - **Behaviour.** An `article` named by its title and described by its excerpt. Focusable from
 *   script only (`tabIndex={-1}`), with a focus ring then; Tab goes to the title link, then
 *   Acknowledge. Screen readers hear "Announcement" (the badge's text), then the title.
 * - **Exit.** An S2 container that takes programmatic focus and holds actions, or `Card` gaining
 *   both.
 */
export function AnnouncementBanner({
  id,
  title: titleText,
  authorName,
  groupName,
  publishedAt,
  excerpt,
  href,
  requiresAcknowledgement = true,
  canAcknowledge = true,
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
        {/* Size M: its label is 14px, in Switzer by Beacon's type rule. S2's default, S, sets 12px
            in the sans, which the rule keeps for Geist Mono. */}
        <Badge
          variant="neutral"
          fillStyle="subtle"
          size="M"
          styles={style({alignSelf: 'start'})}>
          Announcement
        </Badge>
        <h2 id={titleId} className={title}>
          <Link href={href} className={renderProps => `${titleLink(renderProps)} ${titleTarget}`}>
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
      {canAcknowledge && (
        <Button
          variant="primary"
          isPending={isAcknowledging}
          onPress={onAcknowledge}
          aria-describedby={titleId}
          styles={style({alignSelf: 'start'})}>
          {requiresAcknowledgement ? 'Acknowledge' : 'Dismiss'}
        </Button>
      )}
    </article>
  );
}

export interface AnnouncementStripProps {
  /** In the order to show them. */
  announcements: readonly Announcement[];
  onAcknowledge: (id: string) => void;
  /**
   * Announcements whose acknowledgement is on its way. When one succeeds, drop the announcement no
   * later than its id leaves this set: an id that leaves while its banner stays is taken as a
   * failed request, so the banner leaving later isn't heard as acknowledged.
   */
  acknowledgingIds?: ReadonlySet<string>;
}

const strip = style({display: 'flex', flexDirection: 'column', gap: 12});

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

/**
 * The announcements pinned at the top of the home feed, in the order given, until each is
 * acknowledged. Nothing shows when there are none.
 *
 * When a banner leaves after the reader acknowledged it here, screen readers hear "Announcement
 * acknowledged", through the shared announcer (`./announce`). If focus was on it (on its
 * Acknowledge, as pressing leaves it), focus moves to the next banner, or the previous one if it
 * was the last, or the page heading if none are left.
 */
export function AnnouncementStrip({
  announcements,
  onAcknowledge,
  acknowledgingIds
}: AnnouncementStripProps) {
  const section = useRef<HTMLElement>(null);
  // The announcements as last rendered, to find a gone banner's neighbours.
  const shown = useRef(announcements);
  // Acknowledged here and not gone yet (nor failed).
  const acknowledged = useRef(new Set<string>());
  // The banner whose Acknowledge was pressed last, which has focus unless the reader moved on.
  const focusOwner = useRef<string | null>(null);
  // Of those, the ones that were dismissed rather than acknowledged, for what screen readers hear.
  const dismissed = useRef(new Set<string>());
  // The acknowledgements on their way as last rendered, to notice one that ended.
  const wasAcknowledging = useRef(acknowledgingIds);

  // A layout effect: the gone banner is already out of the DOM, and focus moves before paint.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = announcements;
    const remaining = new Set(announcements.map(announcement => announcement.id));

    // Focus follows the banner the reader pressed when it goes, acknowledged or not.
    const owner = focusOwner.current;
    if (owner !== null && !remaining.has(owner)) {
      focusOwner.current = null;
      if (focusWasLost()) focusTargetAfter(before, owner, remaining, section.current)?.focus();
    }

    const gone = [...acknowledged.current].filter(id => !remaining.has(id));
    if (gone.length === 0) return;
    for (const id of gone) acknowledged.current.delete(id);
    // What the reader did last: the banner they pressed, if it's one that went.
    const last = owner !== null && gone.includes(owner) ? owner : gone[gone.length - 1];
    const wasDismissed = last !== undefined && dismissed.current.has(last);
    for (const id of gone) dismissed.current.delete(id);
    announce(wasDismissed ? 'Announcement dismissed' : 'Announcement acknowledged');
  }, [announcements]);

  // An acknowledgement that ended while its banner stayed failed (the page says why): forget it,
  // so the banner leaving later, say when the announcement ends, isn't heard as acknowledged.
  useLayoutEffect(() => {
    const before = wasAcknowledging.current;
    wasAcknowledging.current = acknowledgingIds;
    if (!before) return;
    const remaining = new Set(announcements.map(announcement => announcement.id));
    for (const id of before) {
      if (acknowledgingIds?.has(id) || !remaining.has(id)) continue;
      acknowledged.current.delete(id);
      dismissed.current.delete(id);
    }
  }, [acknowledgingIds, announcements]);

  if (announcements.length === 0) return null;
  return (
    <section ref={section} aria-label="Announcements" className={strip}>
      {announcements.map(announcement => (
        <AnnouncementBanner
          key={announcement.id}
          {...announcement}
          isAcknowledging={acknowledgingIds?.has(announcement.id) ?? false}
          onAcknowledge={() => {
            acknowledged.current.add(announcement.id);
            if (announcement.requiresAcknowledgement === false) {
              dismissed.current.add(announcement.id);
            }
            focusOwner.current = announcement.id;
            onAcknowledge(announcement.id);
          }}
        />
      ))}
    </section>
  );
}
