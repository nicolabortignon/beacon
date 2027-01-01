import type {Announcement} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ProgressCircle,
  StatusLight
} from '@react-spectrum/s2';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery} from '@tanstack/react-query';
import {useId, useRef} from 'react';
import {Link} from 'react-aria-components';
import {PageLayout} from '../app/PageLayout';
import {announcementHref, announcementsQuery} from '../lib/announcements';
import {errorMessage} from '../lib/errors';
import {formatRelativeTime} from '../lib/format';
import {postHref} from '../lib/links';
import {useListShowMore} from '../lib/useListShowMore';
import {useNow} from '../ui/useNow';

// The list, then "Show more" under it; neither widens the page.
const area = style({display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0});

const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

const card = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 16,
  borderRadius: 'lg',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  backgroundColor: 'layer-2'
});

const title = style({font: 'title', color: 'heading', margin: 0, overflowWrap: 'anywhere'});

// S2's Link sets its own font when standalone, so the title is a React Aria link styled here.
const titleLink = style({
  ...focusRing(),
  borderRadius: 'sm',
  color: {default: 'heading', forcedColors: 'LinkText'},
  textDecoration: {default: 'none', isHovered: 'underline', isFocusVisible: 'underline'}
});

// Metadata: Geist Mono at a fixed 12px.
const metadata = style({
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

/**
 * Company announcements, live and ended, newest published first, a page at a time, each linking
 * to its report (or to its post, for readers who can't see the report). One of the Admin pages,
 * for owners and admins (AdminLayout turns anyone else away), and linked from each report.
 */
export function AnnouncementsPage() {
  const announcements = useInfiniteQuery(announcementsQuery);
  const shown = announcements.data?.pages.flatMap(page => page.items) ?? [];
  const canPublish = announcements.data?.pages[0]?.viewerCanPublish ?? false;
  const listRef = useRef<HTMLUListElement>(null);
  const {showMore, controls} = useListShowMore(announcements, listRef);

  return (
    <PageLayout
      title="Announcements"
      description="Live announcements are pinned at the top of everyone’s home feed until they acknowledge or dismiss them. Up to 3 can be live at once.">
      <div className={area}>
        {announcements.isPending ? (
          <ProgressCircle isIndeterminate aria-label="Loading announcements" />
        ) : announcements.isError && shown.length === 0 ? (
          <IllustratedMessage styles={style({marginY: 32})}>
            <Heading level={2}>Announcements couldn’t be loaded</Heading>
            <Content>{errorMessage(announcements.error)}</Content>
            <ButtonGroup>
              <Button variant="secondary" onPress={() => void announcements.refetch()}>
                Try again
              </Button>
            </ButtonGroup>
          </IllustratedMessage>
        ) : shown.length === 0 ? (
          <IllustratedMessage styles={style({marginY: 32})}>
            <Heading level={2}>No announcements yet</Heading>
            <Content>
              {canPublish
                ? 'To make one, open the menu on one of your posts in the company group and choose “Make an announcement”.'
                : 'Announcements from your organisation’s owners and admins appear here.'}
            </Content>
          </IllustratedMessage>
        ) : (
          <ul ref={listRef} aria-label="Announcements" className={list}>
            {shown.map(announcement => (
              <li key={announcement.id}>
                <AnnouncementItem announcement={announcement} />
              </li>
            ))}
          </ul>
        )}
        {announcements.hasNextPage && (
          <div ref={controls}>
            {announcements.isFetchNextPageError ? (
              <InlineAlert variant="negative">
                <Heading>More announcements couldn’t be loaded</Heading>
                <Content>
                  {errorMessage(announcements.error)}{' '}
                  <Button
                    variant="secondary"
                    isPending={announcements.isFetchingNextPage}
                    onPress={showMore}>
                    Try again
                  </Button>
                </Content>
              </InlineAlert>
            ) : (
              <Button
                variant="secondary"
                isPending={announcements.isFetchingNextPage}
                onPress={showMore}>
                Show more announcements
              </Button>
            )}
          </div>
        )}
      </div>
    </PageLayout>
  );
}

/** Live or ended, its title, who published it where and when, and how many acknowledged it. */
function AnnouncementItem({announcement}: {announcement: Announcement}) {
  const titleId = useId();
  const now = useNow();
  const {author, group, publishedAt, endedAt, report, viewer} = announcement;
  const verb = announcement.requiresAcknowledgement ? 'acknowledged' : 'dismissed';
  return (
    <article aria-labelledby={titleId} className={card}>
      <StatusLight variant={endedAt ? 'neutral' : 'positive'}>
        {endedAt ? 'Ended' : 'Live'}
      </StatusLight>
      <h2 id={titleId} className={title}>
        <Link
          href={
            viewer.canSeeReport
              ? announcementHref(announcement.id)
              : postHref(announcement.postId)
          }
          className={renderProps => titleLink(renderProps)}>
          {announcement.title}
        </Link>
      </h2>
      <p className={metadata}>
        <span>{author.displayName}</span>
        <span aria-hidden="true">·</span>
        <span>{group.name}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={publishedAt}>{formatRelativeTime(publishedAt, now)}</time>
      </p>
      {report && (
        <p className={metadata}>{`${report.acknowledged} of ${report.audience} ${verb}`}</p>
      )}
    </article>
  );
}
