/**
 * The messages of Beacon's realtime stream (`GET /api/v1/realtime`), as the server sends them:
 * JSON text frames of `{id, type, data, at}`. See docs/plans/2027-01-01-aldebaran-realtime.md, and
 * docs/plans/2027-01-01-arcturus-chat-server.md for the chat events.
 *
 * Hand-written for readability; `events.contract.ts` checks at compile time that they are exactly
 * the server's OpenAPI schemas (generated into @beacon/api). IDs are UUIDv7 strings, times RFC 3339.
 */

/** `post.created`: a post was written. */
export interface PostCreatedData {
  postId: string;
  groupId: string;
  authorId: string;
}

/** `post.updated` (edited, pinned or unpinned) and `post.deleted`. */
export interface PostChangedData {
  postId: string;
  groupId: string;
}

/** `comment.created`: a comment or reply was written. */
export interface CommentCreatedData {
  commentId: string;
  postId: string;
  groupId: string;
  /** The thread's top-level comment for a reply, or `null`. */
  parentId: string | null;
  authorId: string;
  /** The post's `commentCount` now. */
  commentCount: number;
}

/** `comment.updated`: a comment's body changed. */
export interface CommentChangedData {
  commentId: string;
  postId: string;
  groupId: string;
}

/**
 * `comment.deleted`; deleting a top-level comment hides its replies too. When a moderator removed it
 * (`removedByModerator`), it stays in its place as a tombstone instead, its replies under it.
 */
export interface CommentDeletedData {
  commentId: string;
  postId: string;
  groupId: string;
  /** The post's `commentCount` now. */
  commentCount: number;
  /** A moderator removed it: turn it into its tombstone in place and keep its replies. */
  removedByModerator: boolean;
}

/** How many people reacted with each type: all seven, zeros included. */
export interface ReactionCounts {
  like: number;
  love: number;
  celebrate: number;
  thanks: number;
  insightful: number;
  funny: number;
  sad: number;
}

/** `reactions.changed`: the reactions now, without anyone's own (keep your own locally). */
export interface ReactionsChangedData {
  postId: string;
  /** The comment whose reactions changed, or `null` for the post's. */
  commentId: string | null;
  groupId: string;
  counts: ReactionCounts;
  total: number;
  /** A post's last reactors, as `Post.reactions.recent` (at most 3, newest first); `null` for a comment's reactions. */
  recent: UserSummary[] | null;
}

export interface PollOptionCount {
  id: string;
  voteCount: number;
}

/** `poll.changed`: votes changed, or the poll closed (by hand, or by itself at `closesAt`). */
export interface PollChangedData {
  postId: string;
  groupId: string;
  /** Every option, in display order. */
  options: PollOptionCount[];
  voterCount: number;
  /** When it closed, or `null` while open. */
  closedAt: string | null;
}

/** `seen.changed`: someone saw a post for the first time. */
export interface SeenChangedData {
  postId: string;
  groupId: string;
  seenCount: number;
}

export type GroupRole = 'admin' | 'moderator' | 'member';

/**
 * `membership.changed`: your membership of a group, or your request to join it, changed; or the
 * group was deleted (`role: null`, gone for everyone) or restored (your role again).
 */
export interface MembershipChangedData {
  groupId: string;
  /** Your role now, or `null` when you aren't a member or the group was deleted. Refetch the group. */
  role: GroupRole | null;
}

/** `announcement.published`: a post was published as a company announcement; refetch the pending list. */
export interface AnnouncementPublishedData {
  announcementId: string;
  postId: string;
  groupId: string;
}

export type AnnouncementEndReason = 'ended' | 'unpublished' | 'post_deleted';

/** `announcement.ended`: an announcement stopped being pinned; drop it. */
export interface AnnouncementEndedData {
  announcementId: string;
  postId: string;
  groupId: string;
  reason: AnnouncementEndReason;
}

/** `announcement.acknowledged`: you acknowledged (or dismissed) it on another device; drop it here. */
export interface AnnouncementAcknowledgedData {
  announcementId: string;
}

export type NotificationKind =
  | 'post_mention'
  | 'comment_mention'
  | 'post_comment'
  | 'comment_reply'
  | 'poll_closed'
  | 'followed_post_comment'
  | 'group_admin_appointed'
  | 'required_group_added'
  | 'report_resolved'
  | 'content_removed';

/**
 * `notification.created`: you have a new notification. It carries nothing of its content:
 * refetch the first page of `GET /me/notifications` and `GET /me/unread-counts`.
 */
export interface NotificationCreatedData {
  notificationId: string;
  kind: NotificationKind;
}

/**
 * A person's profile photo: square paths under the server's origin (`thumb` 128 px, `large` up
 * to 512 px), or `null` on a person without one.
 */
export interface PersonPhoto {
  thumb: string;
  large: string;
}

/** A person, as messages name their authors. */
export interface UserSummary {
  id: string;
  displayName: string;
  jobTitle: string | null;
  department: string | null;
  photo: PersonPhoto | null;
}

export type ChatRole = 'admin' | 'member';

/** JPEG, PNG, GIF and WebP uploads become images; everything else is a file, a download. */
export type AttachmentKind = 'image' | 'file';

/** Paths under the server's origin, such as `/api/v1/media/{id}/large`. */
export interface MediaUrls {
  full: string;
  large: string | null;
  thumb: string | null;
}

/** An image or file on a chat message (or a post), as `@beacon/core`'s `Attachment`. */
export interface Attachment {
  id: string;
  kind: AttachmentKind;
  name: string;
  contentType: string;
  size: number;
  width: number | null;
  height: number | null;
  animated: boolean;
  placeholder: string | null;
  altText: string;
  urls: MediaUrls;
}

/** The seven reactions, in display order. */
export type ReactionType = 'like' | 'love' | 'celebrate' | 'thanks' | 'insightful' | 'funny' | 'sad';

/** Reactions, as `@beacon/core`'s `ReactionSummary`. In events `viewerReaction` is always `null`. */
export interface ReactionSummary {
  counts: ReactionCounts;
  total: number;
  viewerReaction: ReactionType | null;
}

/** How a reply's quote shows to its reader. */
export type QuoteState = 'visible' | 'deleted' | 'unavailable';

/**
 * The message a reply quotes, as the recipient may see it: `unavailable` (nothing, not even its
 * ID) when it's from before their history began.
 */
export interface ConversationMessageQuote {
  state: QuoteState;
  id: string | null;
  author: UserSummary | null;
  /** Plain text; render it as text. */
  excerpt: string | null;
  attachmentCount: number;
}

/** A chat message, as `GET /conversations/{id}/messages` lists it. `body` is Beacon Markdown. */
export interface ConversationMessage {
  id: string;
  conversationId: string;
  author: UserSummary;
  /** `''` once the message is deleted; may be `''` when it has attachments. */
  body: string;
  /** Its images and files, in display order; `[]` once it's deleted. */
  attachments: Attachment[];
  /** The message it answers, as the recipient may see it, or `null`. */
  replyTo: ConversationMessageQuote | null;
  /** Its reactions, nobody's own (`viewerReaction: null`): keep yours. */
  reactions: ReactionSummary;
  createdAt: string;
  /** When its author last edited it, or `null`. */
  editedAt: string | null;
  /** When it was deleted (it stays as a tombstone in its place, without attachments), or `null`. */
  deletedAt: string | null;
  /** A moderator removed it. */
  removedByModerator: boolean;
}

/**
 * `message.created`: a chat message was sent, here whole. Reaches whoever is in the conversation
 * when it's delivered and was there when it was sent, the sender's other devices included (match
 * your own sends by `message.id`).
 */
export interface MessageCreatedData {
  conversationId: string;
  message: ConversationMessage;
}

/**
 * `message.deleted`: a chat message was deleted for everyone. Keep it in its place as a tombstone
 * ("Removed by a moderator" when `removedByModerator`), with its author and time, as
 * `GET /conversations/{id}/messages` now shows it. Reaches the same people as `message.created`.
 */
export interface MessageDeletedData {
  conversationId: string;
  messageId: string;
  deletedAt: string;
  removedByModerator: boolean;
}

/**
 * `message.updated`: a chat message's body was edited. Update the message if it's loaded, quotes
 * of it (with `excerpt`) and the list's preview. Reaches the same people as `message.deleted`.
 */
export interface MessageUpdatedData {
  conversationId: string;
  messageId: string;
  /** Beacon Markdown, as it is now. */
  body: string;
  /** Its plain text, at most 140 characters, for quotes and the list's preview; `null` when none. */
  excerpt: string | null;
  editedAt: string;
}

/**
 * `message.reactions.changed`: the reactions to a chat message now, without anyone's own (keep
 * your `viewerReaction`).
 */
export interface MessageReactionsChangedData {
  conversationId: string;
  messageId: string;
  counts: ReactionCounts;
  total: number;
}

/** `message.own_reaction.changed`: your reaction to a chat message, set on another device (`null`: taken back). */
export interface MessageOwnReactionChangedData {
  conversationId: string;
  messageId: string;
  reaction: ReactionType | null;
}

/** `conversation.updated`: a group was renamed, or its people or their roles changed; refetch it. */
export interface ConversationUpdatedData {
  conversationId: string;
}

/**
 * `conversation.membership.changed`: you started or were added to a conversation, were made admin or
 * member, or left or were removed (`role: null`): add, refetch or drop it.
 */
export interface ConversationMembershipChangedData {
  conversationId: string;
  role: ChatRole | null;
}

/**
 * `conversation.read`: you marked the conversation read on another device. Show the same row
 * (marker, unread count, "@") here, and fetch `GET /me/unread-counts` again (gathered, after up to
 * a second). Sending says nothing: your other devices get `message.created`.
 */
export interface ConversationReadData {
  conversationId: string;
  /** The newest message you've read, or `null` when none. */
  lastReadMessageId: string | null;
  /** Messages from others after it, up to 100, which stands for "99+". */
  unreadCount: number;
  /** An unread message mentions you, or replies to one of yours. */
  mentioned: boolean;
}

/** How many of the people who can see your newest message have read it (as `Conversation.receipt`). */
export interface MessageReceipt {
  messageId: string;
  seenCount: number;
  audienceCount: number;
}

/**
 * `receipt.changed`: someone read past your newest message, or it changed (you deleted it): the
 * conversation's `receipt` now. Only while you share read receipts.
 */
export interface ReceiptChangedData {
  conversationId: string;
  receipt: MessageReceipt;
}

/**
 * `typing.started`: someone started or kept typing in a conversation (at most once every 2 s each).
 * Show them as typing for `TYPING_TIMEOUT_MS`, until `typing.stopped`, or until a `message.created`
 * from them, whichever comes first. Never sent about you, and carries nothing of what they type.
 *
 * `typing.stopped`: they emptied the composer, sent, or closed the conversation.
 */
export interface TypingData {
  conversationId: string;
  userId: string;
}

/**
 * Whether a person is active in Beacon right now. Unknown IDs, deactivated and sample people, and
 * people who don't share their presence, all read `active: false`.
 */
export interface PersonPresence {
  userId: string;
  active: boolean;
}

/**
 * `presence`: the answer to `presence.watch`, each person watched in the order asked. It may also
 * come unasked, after the socket fell too far behind to take a `presence.changed`: either way,
 * replace what you show for everyone watched.
 */
export interface PresenceData {
  people: PersonPresence[];
}

/** `presence.changed`: a watched person became active, or stopped being active (30 s after going idle). */
export type PresenceChangedData = PersonPresence;

/** `ready`: replay is done; live from here. */
export interface ReadyData {
  /** How often `heartbeat` comes; hearing nothing for twice as long means the socket is dead. */
  heartbeatSeconds: number;
}

/** `resync` and `heartbeat` carry nothing. */
export type EmptyData = Record<string, never>;

/** The events apps subscribe to, by `type`. */
export interface RealtimeEventMap {
  'post.created': PostCreatedData;
  'post.updated': PostChangedData;
  'post.deleted': PostChangedData;
  'comment.created': CommentCreatedData;
  'comment.updated': CommentChangedData;
  'comment.deleted': CommentDeletedData;
  'reactions.changed': ReactionsChangedData;
  'poll.changed': PollChangedData;
  'seen.changed': SeenChangedData;
  'membership.changed': MembershipChangedData;
  'announcement.published': AnnouncementPublishedData;
  'announcement.ended': AnnouncementEndedData;
  'announcement.acknowledged': AnnouncementAcknowledgedData;
  'notification.created': NotificationCreatedData;
  'message.created': MessageCreatedData;
  'message.updated': MessageUpdatedData;
  'message.deleted': MessageDeletedData;
  'message.reactions.changed': MessageReactionsChangedData;
  'message.own_reaction.changed': MessageOwnReactionChangedData;
  'conversation.updated': ConversationUpdatedData;
  'conversation.membership.changed': ConversationMembershipChangedData;
  'conversation.read': ConversationReadData;
  'receipt.changed': ReceiptChangedData;
  'typing.started': TypingData;
  'typing.stopped': TypingData;
  presence: PresenceData;
  'presence.changed': PresenceChangedData;
}

/** Every message type, the socket's own included (`resync`, `ready`, `heartbeat`). */
export interface RealtimeMessageMap extends RealtimeEventMap {
  resync: EmptyData;
  ready: ReadyData;
  heartbeat: EmptyData;
}

export type RealtimeEventType = keyof RealtimeEventMap;
export type RealtimeMessageType = keyof RealtimeMessageMap;

/** A message of one of the types `K` (all by default). */
export type RealtimeMessage<K extends RealtimeMessageType = RealtimeMessageType> = {
  [T in K]: {
    /** The cursor after this message: opaque, never parse or compare it. */
    id: string;
    type: T;
    data: RealtimeMessageMap[T];
    at: string;
  };
}[K];

/** The event types, in the order the server documents them. */
export const REALTIME_EVENT_TYPES = [
  'post.created',
  'post.updated',
  'post.deleted',
  'comment.created',
  'comment.updated',
  'comment.deleted',
  'reactions.changed',
  'poll.changed',
  'seen.changed',
  'membership.changed',
  'announcement.published',
  'announcement.ended',
  'announcement.acknowledged',
  'notification.created',
  'message.created',
  'message.updated',
  'message.deleted',
  'message.reactions.changed',
  'message.own_reaction.changed',
  'conversation.updated',
  'conversation.membership.changed',
  'conversation.read',
  'receipt.changed',
  'typing.started',
  'typing.stopped',
  'presence',
  'presence.changed',
] as const satisfies readonly RealtimeEventType[];

/**
 * The ephemeral types: never stored or replayed, dropped when the socket is behind. Their `id`
 * repeats the current cursor, so they never move it.
 */
export const EPHEMERAL_EVENT_TYPES = [
  'typing.started',
  'typing.stopped',
  'presence',
  'presence.changed',
] as const satisfies readonly RealtimeEventType[];

/** `typing.start` and `typing.stop`: the person is typing in, or stopped typing in, a conversation. */
export interface TypingSignalData {
  conversationId: string;
}

/** `presence.set`: whether this socket is in use (the page or app in front and being used). */
export interface PresenceSetData {
  active: boolean;
}

/** `presence.watch`: the people to watch, at most `PRESENCE_WATCH_MAX` (more are cut); `[]` watches nobody. */
export interface PresenceWatchData {
  userIds: string[];
}

/** What a client may send, by `type`. */
export interface RealtimeClientMessageMap {
  'typing.start': TypingSignalData;
  'typing.stop': TypingSignalData;
  'presence.set': PresenceSetData;
  'presence.watch': PresenceWatchData;
}

export type RealtimeClientMessageType = keyof RealtimeClientMessageMap;

/**
 * A message from the client: a JSON text frame of `{type, data}`, at most `CLIENT_MESSAGE_MAX_BYTES`.
 * The server takes 60 a minute per socket in bursts of 20, drops the rest, and closes a socket that
 * sends more than 120 in a minute (`CLOSE_CODES.tooManyMessages`).
 */
export type RealtimeClientMessage<K extends RealtimeClientMessageType = RealtimeClientMessageType> = {
  [T in K]: { type: T; data: RealtimeClientMessageMap[T] };
}[K];

/**
 * The client messages apps send themselves: typing. Presence goes through the client's
 * `setPresence` and `watchPresence`, which remember it to say again after every reconnect.
 */
export type TypingClientMessage = RealtimeClientMessage<'typing.start' | 'typing.stop'>;

/** The largest client message the server takes, in bytes. */
export const CLIENT_MESSAGE_MAX_BYTES = 4096;
/** The most people one socket watches; `presence.watch` is cut to this many. */
export const PRESENCE_WATCH_MAX = 50;

/** The close codes the server uses. */
export const CLOSE_CODES = {
  /** The server is shutting down: reconnect with backoff and resume. */
  goingAway: 1001,
  /** More than 120 client messages in a minute (a client bug): reconnect with backoff. */
  tooManyMessages: 1008,
  /** A client message was over 4 KiB. */
  tooBig: 1009,
  /** The server failed: reconnect with backoff and resume. */
  serverError: 1011,
  /** The session ended (signed out, revoked, expired, deactivated): sign in again. */
  sessionEnded: 4001,
  /** Too slow to keep up: reconnect and resume. */
  tooSlow: 4008,
  /** Nothing was heard from the client: reconnect and resume. */
  idle: 4010,
} as const;

/** The envelope of any message, a type this client doesn't know included. */
export interface Envelope {
  id: string;
  type: string;
  data: Record<string, unknown>;
  at: string;
}

const KNOWN = new Set<string>([...REALTIME_EVENT_TYPES, 'resync', 'ready', 'heartbeat']);

/** Whether `type` is one this client knows. */
export function isKnownType(type: string): type is RealtimeMessageType {
  return KNOWN.has(type);
}

/**
 * Reads a text frame: the envelope if it's well formed (whatever its type, so a newer server's
 * events still move the cursor on), otherwise `null`.
 */
export function parseEnvelope(text: unknown): Envelope | null {
  if (typeof text !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { id, type, data, at } = value as Record<string, unknown>;
  const isObject = typeof data === 'object' && data !== null && !Array.isArray(data);
  if (typeof id !== 'string' || id === '' || typeof type !== 'string' || typeof at !== 'string' || !isObject) {
    return null;
  }
  return { id, type, data: data as Record<string, unknown>, at };
}
