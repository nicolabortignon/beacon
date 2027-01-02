import type {PersonPhoto} from '@beacon/core';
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
import {formatRelativeTime, plural} from '../../lib/format';
import {PersonAvatar} from '../PersonAvatar';
import {PersonAvatarGroup, type PersonAvatarGroupPerson} from '../PersonAvatarGroup';
import {UnreadBadge, unreadCount, unreadLabel} from '../unread';
import {useNow} from '../useNow';
import {type ChatMessageDeletion, tombstoneText} from './chatModel';

/** One conversation, as the chat list shows it. Plain props: the list knows nothing of the API. */
export interface ConversationItem {
  id: string;
  /** The group's name, or the other members' names. */
  name: string;
  /** A one-to-one's other person, for the colour of their initials. Left out for groups. */
  avatarId?: string;
  /** A one-to-one's other person's photo, shown over their initials. Left out for groups. */
  avatarPhoto?: PersonPhoto | null;
  /**
   * A group's members besides the reader, as the server lists them (up to 5, those there longest
   * first): the first three show overlapping, as photos or initials. Left out for a one-to-one; a
   * group with no one listed shows its name's initials in grey.
   */
  members?: readonly PersonAvatarGroupPerson[];
  /**
   * A group's number of people, the reader included, as the server counts them: the "+N" under the
   * initials counts the others from it. Left out for a one-to-one.
   */
  memberCount?: number;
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
  /**
   * A one-to-one's other person is active in Beacon now (Betelgeuse): a dot on their avatar, and
   * "active now" in the row's name. Left out for groups.
   */
  isActive?: boolean;
  /**
   * Who is typing there now, as `typingText` says it ("Ada Lovelace is typing…"): shown in place
   * of the last message, and said in the row's name in its place.
   */
  typingText?: string;
  /** The conversation's page; app paths are typed through AppShell's RouterConfig. */
  href: NonNullable<LinkProps['href']>;
}

// Inside a ListView row, children are laid out on the row's grid: S2 names its areas "icon",
// "label", "description" and "trailing-icon". Rows opt out of forced colours (S2 paints their
// states itself), so every colour here names its forced-colours value too.
//
// The leading cell is as wide as a group's avatars in every row, so names line up down the list: a
// group's three 20px circles, overlapping by S2's quarter, are 50px wide (20 + 15 + 15) and fill
// it, with "+N" under them, not after them as in S2's AvatarGroup, which would push the group's
// name to the right. A one-to-one's 32px avatar sits centred on it, 9px in from each edge. Both
// scale with S2's touch scale (40 and 62.5 in a 62.5px cell). Decorative, so not a target.
const avatarCell = style({
  gridArea: 'icon',
  gridRowEnd: 'span 2',
  alignSelf: 'center',
  display: 'flex',
  justifyContent: 'center',
  width: 50,
  marginEnd: 12
});

/** A group shows its first three members, with "+N" for the rest. */
const GROUP_AVATARS_SHOWN = 3;

export type ConversationAvatarProps = Pick<
  ConversationItem,
  'name' | 'avatarId' | 'avatarPhoto' | 'members' | 'memberCount' | 'isActive'
>;

/**
 * Who a conversation is with, as the list row and the thread's header show it: a one-to-one's
 * other person (their photo or initials), or a group's first three members overlapping, as photos
 * or initials, with "+N" under them for the others, counted from `memberCount`. A group with no
 * one else listed shows its name's initials in grey. A one-to-one's other person who is active
 * has the presence dot (`isActive`). Decorative: the name next to it says who, and whether active.
 */
export function ConversationAvatar({
  name,
  avatarId,
  avatarPhoto,
  members,
  memberCount,
  isActive
}: ConversationAvatarProps) {
  if (members && members.length > 0) {
    return (
      <PersonAvatarGroup
        people={members}
        max={GROUP_AVATARS_SHOWN}
        // memberCount includes the reader, who isn't among the members.
        total={memberCount === undefined ? undefined : memberCount - 1}
      />
    );
  }
  return (
    <PersonAvatar name={name} id={avatarId} photo={avatarPhoto ?? null} isActive={isActive} />
  );
}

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

// The open conversation's mark, as S2's SideNav marks its current item: a 2px gray-800 bar at the
// row's start edge (Highlight in forced colours), a shape rather than a colour alone. S2 1.9.0's
// ListView marks the open item only through selection, and its highlight selection takes a click
// on a link row as selecting it, opening the link on a double click; so the mark is drawn here,
// decorative, and screen readers hear "current conversation" in the row's name.
const currentMark = style({
  position: 'absolute',
  insetStart: 0,
  top: 8,
  bottom: 8,
  width: '[2px]',
  borderRadius: 'full',
  backgroundColor: {default: 'gray-800', forcedColors: 'Highlight'}
});

/**
 * The last message as the row shows it: who is typing while someone is, otherwise what its
 * tombstone says when it was deleted.
 */
function previewOf(conversation: ConversationItem): {text?: string; isTombstone: boolean} {
  if (conversation.typingText) return {text: conversation.typingText, isTombstone: false};
  const tombstone =
    conversation.lastMessageDeletion && tombstoneText(conversation.lastMessageDeletion);
  return tombstone
    ? {text: tombstone, isTombstone: true}
    : {text: conversation.excerpt, isTombstone: false};
}

/**
 * The row's accessible name, which is also what typeahead matches: the conversation, whether its
 * other person is active ("Ada Lovelace, active now", the dot's words), whether it's the one open,
 * its unread count as the badge shows it, when, then the last message (or who is typing, or what
 * its tombstone says).
 */
function labelOf(conversation: ConversationItem, when: string, isCurrent = false): string {
  // A group's size follows its name ("All hands, 20 people, 2 unread"), as the app reads it: the
  // overlapping avatars that show it are hidden from screen readers.
  const sized =
    conversation.memberCount === undefined
      ? conversation.name
      : `${conversation.name}, ${plural(conversation.memberCount, 'person', 'people')}`;
  const present = conversation.isActive ? `${sized}, active now` : sized;
  const name = isCurrent ? `${present}, current conversation` : present;
  const summary = `${unreadLabel(name, conversation.unreadCount)}, ${when}`;
  const {text} = previewOf(conversation);
  return text ? `${summary}. ${text}` : summary;
}

export type ConversationListItemProps = ConversationItem & {
  /** The time relative times count from; the list passes its own, updated every minute. */
  now?: number;
  /** Whether it's the conversation open beside the list (the chat split view, from 1280px). */
  isCurrent?: boolean;
};

/**
 * One conversation: a person's photo or initials (with the presence dot while they're active), or
 * a group's first three members' overlapping with "+N" under them; the name (bold while unread),
 * the last message on one line (or who is typing; or, deleted, what its tombstone says, in Geist
 * Mono), the time, and the unread count. The whole row is a
 * link, named by the conversation, so the avatars are hidden from screen readers. It renders
 * a ListViewItem, so it goes inside a ConversationList (or another S2 ListView).
 */
export function ConversationListItem(props: ConversationListItemProps) {
  const {
    id,
    name,
    avatarId,
    avatarPhoto,
    members,
    memberCount,
    lastActivityAt,
    unreadCount: count,
    href,
    isActive,
    isCurrent = false
  } = props;
  const when = formatRelativeTime(lastActivityAt, props.now);
  const isUnread = unreadCount(count) > 0;
  const preview = previewOf(props);
  return (
    <ListViewItem id={id} href={href} textValue={labelOf(props, when, isCurrent)}>
      {isCurrent && <span className={currentMark} aria-hidden="true" data-current-mark="" />}
      <span className={avatarCell}>
        <ConversationAvatar
          name={name}
          avatarId={avatarId}
          avatarPhoto={avatarPhoto}
          members={members}
          memberCount={memberCount}
          isActive={isActive}
        />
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
  /** The conversation open beside the list, marked in it (the chat split view, from 1280px). */
  currentId?: string;
  /** S2 style macro styles for the list, such as its margins. */
  styles?: ListViewProps<ConversationItem>['styles'];
}

/**
 * The reader's conversations, in the order given (most recent activity first): an S2 ListView, so
 * the list is a single tab stop, the arrow keys move between rows, and Enter (or a click) opens
 * one. It grows with its items and the page scrolls; the page adds more with "Show more". With
 * `currentId`, the open conversation's row is marked.
 */
export function ConversationList({
  items,
  'aria-label': ariaLabel = 'Conversations',
  onAction,
  loadingState,
  currentId,
  styles
}: ConversationListProps) {
  const now = useNow();
  return (
    <ListView
      aria-label={ariaLabel}
      items={items}
      dependencies={[now, currentId]}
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
      {item => <ConversationListItem {...item} now={now} isCurrent={item.id === currentId} />}
    </ListView>
  );
}
