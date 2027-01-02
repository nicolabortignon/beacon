import {
  Content,
  Heading,
  IllustratedMessage,
  ListView,
  ListViewItem,
  type ListViewProps
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {metaFont} from '../meta' with {type: 'macro'};
import type {LinkProps} from 'react-aria-components';
import {Initials} from '../../app/Initials';
import {formatRelativeTime} from '../../lib/format';
import {UnreadBadge, unreadCount, unreadLabel} from '../unread';
import {useNow} from '../useNow';
import {type ChatMessageDeletion, tombstoneText} from './chatModel';

/** One conversation, as the chat list shows it. Plain props: the list knows nothing of the API. */
export interface ConversationItem {
  id: string;
  /** The group's name, or the other members' names. */
  name: string;
  /** A one-to-one's other person, for the colour of their initials. Left out for groups (grey). */
  avatarId?: string;
  /** Plain text of the last message, shown on one line: "Ben: the new icons are in". */
  excerpt?: string;
  /**
   * How the last message was deleted, when it was: in place of an excerpt, the row says what the
   * thread's tombstone says ("Removed by a moderator", or "This message was deleted").
   */
  lastMessageDeletion?: ChatMessageDeletion;
  /** When the last message was sent (ISO 8601). */
  lastActivityAt: string;
  /** Messages the reader hasn't read; the server stops counting at 100 ("99+"). */
  unreadCount: number;
  /** The conversation's page; app paths are typed through AppShell's RouterConfig. */
  href: NonNullable<LinkProps['href']>;
}

// Inside a ListView row, children are laid out on the row's grid: S2 names its areas "icon",
// "label", "description" and "trailing-icon". Rows opt out of forced colours (S2 paints their
// states itself), so every colour here names its forced-colours value too.
const avatarCell = style({
  gridArea: 'icon',
  gridRowEnd: 'span 2',
  alignSelf: 'center',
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
  gap: 2,
  minWidth: 0
});

const nameText = style({
  font: 'ui',
  color: {default: 'neutral', forcedColors: 'ButtonText'},
  overflowWrap: 'anywhere'
});

const strong = style({fontWeight: 'bold'});

const excerptText = style({
  font: 'body-sm',
  color: {default: 'neutral-subdued', forcedColors: 'ButtonText'},
  truncate: true
});

const trailing = style({
  gridArea: 'trailing-icon',
  gridRowEnd: 'span 2',
  alignSelf: 'start',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'end',
  gap: 4,
  marginStart: 8
});

// What a deleted last message's tombstone says, set as the thread sets it: Geist Mono at a fixed
// 12px in neutral-subdued, so it doesn't read as something its author wrote.
const tombstoneLine = style({
  ...metaFont(),
  color: {default: 'neutral-subdued', forcedColors: 'ButtonText'},
  truncate: true
});

// Metadata: Geist Mono at a fixed 12px.
const time = style({
  ...metaFont(),
  whiteSpace: 'nowrap',
  color: {default: 'gray-700', forcedColors: 'ButtonText'}
});

/** The last message as the row shows it: what its tombstone says when it was deleted. */
function previewOf(conversation: ConversationItem): {text?: string; isTombstone: boolean} {
  const tombstone =
    conversation.lastMessageDeletion && tombstoneText(conversation.lastMessageDeletion);
  return tombstone
    ? {text: tombstone, isTombstone: true}
    : {text: conversation.excerpt, isTombstone: false};
}

/**
 * The row's accessible name, which is also what typeahead matches: the conversation, its unread
 * count as the badge shows it, when, then the last message (or what its tombstone says).
 */
function labelOf(conversation: ConversationItem, when: string): string {
  const summary = `${unreadLabel(conversation.name, conversation.unreadCount)}, ${when}`;
  const {text} = previewOf(conversation);
  return text ? `${summary}. ${text}` : summary;
}

export type ConversationListItemProps = ConversationItem & {
  /** The time relative times count from; the list passes its own, updated every minute. */
  now?: number;
};

/**
 * One conversation: initials (coloured for a person, grey for a group), the name (bold while
 * unread), the last message on one line (or, deleted, what its tombstone says, in Geist Mono), the
 * time, and the unread count. The whole row is a link. It renders a ListViewItem, so it goes
 * inside a ConversationList (or another S2 ListView).
 */
export function ConversationListItem(props: ConversationListItemProps) {
  const {id, name, avatarId, lastActivityAt, unreadCount: count, href} = props;
  const when = formatRelativeTime(lastActivityAt, props.now);
  const isUnread = unreadCount(count) > 0;
  const preview = previewOf(props);
  return (
    <ListViewItem id={id} href={href} textValue={labelOf(props, when)}>
      <span className={avatarCell}>
        <Initials name={name} id={avatarId} />
      </span>
      <span className={body}>
        <span className={nameText}>
          {isUnread ? <strong className={strong}>{name}</strong> : name}
        </span>
        {preview.text && (
          <span className={preview.isTombstone ? tombstoneLine : excerptText}>{preview.text}</span>
        )}
      </span>
      <span className={trailing}>
        <time dateTime={lastActivityAt} className={time}>
          {when}
        </time>
        {/* The count is in the row's name; the badge is only for the eye. */}
        <UnreadBadge count={count} />
      </span>
    </ListViewItem>
  );
}

export interface ConversationListProps {
  items: readonly ConversationItem[];
  /** Defaults to "Conversations". */
  'aria-label'?: string;
  /** Called with a conversation's id when it's opened, by click or keyboard, as it navigates. */
  onAction?: (id: string) => void;
  /** 'loading' shows a spinner in place of the list while the first page loads. */
  loadingState?: 'loading' | 'idle';
  /** S2 style macro styles for the list, such as its margins. */
  styles?: ListViewProps<ConversationItem>['styles'];
}

/**
 * The reader's conversations, in the order given (most recent activity first): an S2 ListView, so
 * the list is a single tab stop, the arrow keys move between rows, and Enter (or a click) opens
 * one. It grows with its items and the page scrolls; the page adds more with "Show more".
 */
export function ConversationList({
  items,
  'aria-label': ariaLabel = 'Conversations',
  onAction,
  loadingState,
  styles
}: ConversationListProps) {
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
          <Heading level={2}>No conversations yet</Heading>
          <Content>
            Start one with New chat, or with Message on a colleague’s profile.
          </Content>
        </IllustratedMessage>
      )}>
      {item => <ConversationListItem {...item} now={now} />}
    </ListView>
  );
}
