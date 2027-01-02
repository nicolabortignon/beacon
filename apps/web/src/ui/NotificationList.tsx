import type {PersonPhoto} from '@beacon/core';
import {
  Content,
  Heading,
  IllustratedMessage,
  ListView,
  ListViewItem,
  type ListViewProps,
  NotificationBadge
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {LinkProps} from 'react-aria-components';
import {formatRelativeTime} from '../lib/format';
import {measure} from './layout' with {type: 'macro'};
import {metaFont} from './meta' with {type: 'macro'};
import {PersonAvatar} from './PersonAvatar';
import {useNow} from './useNow';

/** One notification, as the list shows it. Plain props: the list knows nothing of the API. */
export interface NotificationItem {
  id: string;
  /** Who did it, shown in bold: "Ada Lovelace". */
  actorName: string;
  /** Their account ID, which gives their initials their own colour, as everywhere else. Grey without. */
  actorId?: string;
  /** Their photo, shown over their initials. Initials alone without it. */
  actorPhoto?: PersonPhoto | null;
  /** What they did, after the name: "mentioned you in", "replied to your post in". */
  action: string;
  /** Where, shown in bold: a group name or a post title. */
  target?: string;
  /** Plain text from the content, shown on at most two lines. */
  excerpt?: string;
  /** When it happened (ISO 8601). */
  createdAt: string;
  isUnread: boolean;
  /** Where the notification leads; app paths are typed through AppShell's RouterConfig. */
  href: NonNullable<LinkProps['href']>;
}

// Inside a ListView row, children are laid out on the row's grid: S2 names its areas "icon",
// "label", "description" and "trailing-icon". Rows opt out of forced colours (S2 paints their
// states itself), so every colour here names its forced-colours value too.
const avatarCell = style({
  gridArea: 'icon',
  gridRowEnd: 'span 2',
  alignSelf: 'start',
  display: 'flex',
  marginEnd: 12
});

const body = style({
  gridColumnStart: 'label',
  gridColumnEnd: 'label',
  gridRowStart: 'label',
  gridRowEnd: 'description',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0
});

const sentence = style({
  font: 'ui',
  color: {default: 'neutral', forcedColors: 'ButtonText'},
  overflowWrap: 'anywhere'
});

const strong = style({fontWeight: 'bold'});

// The excerpt keeps to the readable measure: on a full-width page two lines would otherwise run
// to about 140 characters each.
const excerptText = style({
  font: 'body-sm',
  color: {default: 'neutral-subdued', forcedColors: 'ButtonText'},
  lineClamp: 2,
  overflowWrap: 'anywhere',
  ...measure()
});

// Metadata: Geist Mono at a fixed 12px.
const time = style({
  ...metaFont(),
  color: {default: 'gray-700', forcedColors: 'ButtonText'}
});

// Always there, dot or not, so read and unread rows wrap their text at the same width.
const unreadCell = style({
  gridArea: 'trailing-icon',
  gridRowEnd: 'span 2',
  alignSelf: 'start',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 16,
  // One line of the sentence high, so the dot is centred on its first line at either scale.
  font: 'ui',
  height: '1lh',
  marginStart: 8
});

/** "Ada Lovelace mentioned you in Design" */
function sentenceOf({actorName, action, target}: NotificationItem): string {
  return [actorName, action, target].filter(Boolean).join(' ');
}

/**
 * The row's accessible name, which is also what typeahead matches: "Unread" first when it is,
 * what happened, when, then the excerpt.
 */
function labelOf(notification: NotificationItem, when: string): string {
  const summary = [notification.isUnread && 'Unread', sentenceOf(notification), when]
    .filter(Boolean)
    .join(', ');
  return notification.excerpt ? `${summary}. ${notification.excerpt}` : summary;
}

export type NotificationListItemProps = NotificationItem & {
  /** The time relative times count from; the list passes its own, updated every minute. */
  now?: number;
};

/**
 * One notification: the actor's photo or initials, "**Ada Lovelace** mentioned you in
 * **Design**", the excerpt, the time, and a dot while it's unread. The whole row is a link. It
 * renders a ListViewItem, so it goes inside a NotificationList (or another S2 ListView).
 */
export function NotificationListItem(props: NotificationListItemProps) {
  const {id, actorName, actorId, actorPhoto, action, target, excerpt, createdAt, isUnread, href} =
    props;
  const when = formatRelativeTime(createdAt, props.now);
  return (
    <ListViewItem id={id} href={href} textValue={labelOf(props, when)}>
      <span className={avatarCell}>
        <PersonAvatar name={actorName} id={actorId} photo={actorPhoto ?? null} />
      </span>
      <span className={body}>
        <span className={sentence}>
          <strong className={strong}>{actorName}</strong> {action}
          {target && (
            <>
              {' '}
              <strong className={strong}>{target}</strong>
            </>
          )}
        </span>
        {excerpt && <span className={excerptText}>{excerpt}</span>}
        <time dateTime={createdAt} className={time}>
          {when}
        </time>
      </span>
      <span className={unreadCell}>
        {isUnread && (
          // "Unread" is in the row's name; the dot is only for the eye.
          <span aria-hidden="true" className={style({display: 'contents'})}>
            <NotificationBadge />
          </span>
        )}
      </span>
    </ListViewItem>
  );
}

export interface NotificationListProps {
  items: readonly NotificationItem[];
  /** Defaults to "Notifications". */
  'aria-label'?: string;
  /** Called with a notification's id when it's opened, by click or keyboard, as it navigates. */
  onAction?: (id: string) => void;
  /** 'loading' shows a spinner in place of the list while the first page loads. */
  loadingState?: 'loading' | 'idle';
  /** S2 style macro styles for the list, such as its margins; never a bounded height. */
  styles?: ListViewProps<NotificationItem>['styles'];
}

/**
 * The reader's notifications, newest first as given: an S2 ListView, so the list is a single tab
 * stop, the arrow keys move between rows, and Enter (or a click) opens one. Nothing is selectable.
 *
 * It grows with its items and the page scrolls, as every page does (docs/ui/layout-rules.md): the
 * page adds the next page of notifications with a "Show more" button after the list, so the list
 * never scrolls itself or loads more on its own.
 */
export function NotificationList({
  items,
  'aria-label': ariaLabel = 'Notifications',
  onAction,
  loadingState,
  styles
}: NotificationListProps) {
  const now = useNow();
  return (
    <ListView
      aria-label={ariaLabel}
      items={items}
      dependencies={[now]}
      overflowMode="wrap"
      selectionMode="none"
      onAction={onAction && (key => onAction(String(key)))}
      loadingState={loadingState}
      styles={styles}
      renderEmptyState={() => (
        <IllustratedMessage>
          <Heading level={2}>You’re all caught up</Heading>
          <Content>New notifications appear here.</Content>
        </IllustratedMessage>
      )}>
      {item => <NotificationListItem {...item} now={now} />}
    </ListView>
  );
}
