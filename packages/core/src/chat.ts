/**
 * Beacon chat (Arcturus): one-to-one and group conversations, messages in Beacon Markdown, and
 * each member's "last read" marker, with unread counts; read receipts and the mention marker
 * (Betelgeuse).
 *
 * Mirrors the contract in docs/plans/2027-01-01-arcturus-chat-server.md. chat.contract.ts checks
 * that these are exactly the types generated from the server's OpenAPI contract (@beacon/api).
 * All timestamps are RFC 3339 strings; all IDs are UUIDv7 strings.
 *
 * Only members can read a conversation or learn that it exists (organisation admins included),
 * and members see the messages sent since they joined.
 */

import type { Page, UserSummary } from './accounts';
import type { ReactionSummary } from './engagement';
import type { Attachment, AttachmentInput } from './media';

/** Between exactly two people (one per pair), or a group of 2 to 250. */
export type ConversationKind = 'direct' | 'group';

/** A group's admins rename it, add and remove people and change roles. One-to-ones: both `member`. */
export type ChatRole = 'admin' | 'member';

/**
 * What someone in a conversation can read, chosen once, when they're added (Bellatrix, "Sharing a
 * group chat's history"). Everyone in the conversation can see it.
 */
export type ChatHistory =
  /** There since it began: a one-to-one's two people, a group's first members. */
  | 'from_start'
  /** Added later, with the chat's history (as far back as whoever added them could read). */
  | 'shared'
  /** Added later, with the messages sent from then on. */
  | 'since_joining';

export const CONVERSATION_KINDS: readonly ConversationKind[] = ['direct', 'group'];
export const CHAT_ROLES: readonly ChatRole[] = ['admin', 'member'];
export const CHAT_HISTORIES: readonly ChatHistory[] = ['from_start', 'shared', 'since_joining'];

/** Someone in a conversation. */
export interface ConversationMember {
  user: UserSummary;
  role: ChatRole;
  /** When they joined (for a one-to-one, when it was started). */
  joinedAt: string;
  /** `false` once their account is deactivated: they receive nothing until it's reactivated. */
  active: boolean;
  /** What they can read; it never changes. Read a word you don't know as `from_start`. */
  history: ChatHistory;
  /**
   * Who added them, or `null`: for the first members (`from_start`), for people added before this
   * was recorded, and once that person's account is deleted.
   */
  addedBy: UserSummary | null;
}

/**
 * How a reply's quote shows to its reader: `visible` (author, excerpt, attachment count),
 * `deleted` (its ID and author only: "Message deleted"), or `unavailable`, a message from before
 * the reader's history began, of which nothing is given, not even its ID ("Earlier message").
 */
export type QuoteState = 'visible' | 'deleted' | 'unavailable';

export const QUOTE_STATES: readonly QuoteState[] = ['visible', 'deleted', 'unavailable'];

/**
 * The message a reply quotes, as the reader may see it, read when the reply is loaded (so it
 * follows edits and deletions). Plain text only: render `excerpt` as text, never as Markdown.
 */
export interface ConversationMessageQuote {
  state: QuoteState;
  /** `null` when `unavailable`. */
  id: string | null;
  /** `null` when `unavailable`. */
  author: UserSummary | null;
  /** Plain text, at most 140 characters; only when `visible` and it has text. */
  excerpt: string | null;
  /** 0 unless `visible`. */
  attachmentCount: number;
}

/**
 * A message. `body` is Beacon Markdown: render it with `parseBeaconMarkdown`, never as HTML. For
 * the chat blocks' plain `text`, use `beaconMarkdownPlainText(parseBeaconMarkdown(body))`.
 */
export interface ConversationMessage {
  id: string;
  conversationId: string;
  author: UserSummary;
  /** Beacon Markdown; `''` once the message is deleted, and may be `''` when it has attachments. */
  body: string;
  /**
   * Its images and files, in display order; `[]` when it has none, and once it's deleted. Their
   * `urls` load only for members whose history includes the message, and are served `no-cache`:
   * keep chat images in memory only, so they stop showing once the message is deleted or you leave.
   */
  attachments: Attachment[];
  /**
   * The message it answers, as the caller may see it; `null` when it isn't a reply, the quoted
   * message no longer exists, or this one is deleted.
   */
  replyTo: ConversationMessageQuote | null;
  /**
   * Its reactions (zeros once deleted). `viewerReaction` is the caller's in REST answers and
   * always `null` in realtime events: keep your own when taking counts or a message from an event.
   */
  reactions: ReactionSummary;
  createdAt: string;
  /** When its author last edited it, or `null`: show "Edited". The earlier text isn't kept. */
  editedAt: string | null;
  /**
   * When it was deleted, or `null`. A deleted message stays in its place as a tombstone, with its
   * author and time (no attachments, quote or reactions): show that it was removed, never an
   * empty bubble.
   */
  deletedAt: string | null;
  /** A moderator removed it after someone reported it: "Removed by a moderator". */
  removedByModerator: boolean;
}

/** A conversation's newest message, for the list. */
export interface ConversationMessagePreview {
  id: string;
  author: UserSummary;
  /** Plain text, at most 140 characters; render as text. `null` when there's no text, or it was deleted. */
  excerpt: string | null;
  /** How many images and files it has, 0 to 10 (so "Photo" can stand in for a missing excerpt); 0 once deleted. */
  attachmentCount: number;
  createdAt: string;
  /** When it was deleted, or `null`: it's still the last message, shown as removed. */
  deletedAt: string | null;
  /** A moderator removed it: "Removed by a moderator". */
  removedByModerator: boolean;
}

/** What the caller may do in a conversation. */
export interface ConversationViewer {
  /** `false` in a one-to-one with someone whose account is deactivated (see `cannotSendReason`). */
  canSend: boolean;
  canRename: boolean;
  /** Add people, remove others and change roles. */
  canManageMembers: boolean;
  canLeave: boolean;
  /** What the caller can read: with `since_joining`, the thread can say it starts where they joined. */
  history: ChatHistory;
}

/**
 * How many of the people who can see the caller's newest message have read it (Betelgeuse): only
 * the caller sees this about their own messages. Say it with `receiptWords`.
 */
export interface MessageReceipt {
  /** The caller's newest message they can see that isn't deleted: the receipt sits under it. */
  messageId: string;
  /** Of `audienceCount`, those who have read it and share read receipts. */
  seenCount: number;
  /**
   * The other people in the conversation, with active accounts, who were there when it was sent
   * (newcomers never count for what came before them).
   */
  audienceCount: number;
}

/**
 * `GET /conversations/{id}/messages/{messageId}/seen-by`: who has read one of your own messages,
 * by name, and how many it counts among. People who don't share read receipts never show.
 */
export interface ConversationSeenBy {
  items: UserSummary[];
  audienceCount: number;
}

/** A conversation the caller is in. */
export interface Conversation {
  id: string;
  kind: ConversationKind;
  /** A group's name, or `null` (name it with `conversationTitle`); always `null` for a one-to-one. */
  name: string | null;
  /** Up to 5 of the other people (never the caller), those there longest first; a one-to-one's other person. */
  members: ConversationMember[];
  /** Everyone in it, the caller included. */
  memberCount: number;
  lastMessage: ConversationMessagePreview | null;
  /** Messages from others after the caller's last read one, up to 100, which stands for "99+". Deleted ones don't count. */
  unreadCount: number;
  /** The newest message the caller has read; "New messages" come after it. `null` when none. */
  lastReadMessageId: string | null;
  /**
   * The receipt of the caller's newest message (`receiptWords`); `null` when they have none, or
   * don't share read receipts themselves. Update it from `receipt.changed`; sending resets it to
   * the new message, seen by nobody yet.
   */
  receipt: MessageReceipt | null;
  /** An unread message mentions the caller, or replies to one of their messages: show "@". */
  mentioned: boolean;
  createdAt: string;
  /**
   * The later of when the last message the caller can see was sent and when they joined: the
   * list's order (a conversation whose history was shared with them comes to the top when they're added).
   */
  lastActivityAt: string;
  viewer: ConversationViewer;
}

/** `GET /conversations`, latest activity first. */
export type ConversationsPage = Page<Conversation>;

/** `GET /conversations/{id}/messages`: the newest page first, oldest first within each page. */
export interface ConversationMessagesPage {
  items: ConversationMessage[];
  /** Pass as `before` for the page of older messages; `null` on the oldest page the caller can see. */
  olderCursor: string | null;
}

/** `GET /conversations/{id}/members`: admins first, then by name. */
export interface ConversationMembers {
  items: ConversationMember[];
}

/** `POST /conversations`: a new group, the caller as its admin. */
export interface CreateConversationRequest {
  /** 1 to 249 active people besides the caller. */
  memberIds: string[];
  /** Up to 80 characters; left out, `null` or blank for none. */
  name?: string | null;
}

/**
 * `POST /conversations/direct`: the pair's one-to-one with messages in it (`200`), or a new one
 * (`201`), which an empty one opened before counts as.
 */
export interface StartDirectConversationRequest {
  userId: string;
}

/** `PATCH /conversations/{id}`: `null` or blank takes the name away. */
export interface UpdateConversationRequest {
  name: string | null;
}

/**
 * `POST /conversations/{id}/members`: those already in it are skipped (and keep their history).
 * `shareHistory: true` lets everyone added read the chat's history, as far back as the caller can;
 * left out or `false`, only the messages sent from now on.
 */
export interface AddConversationMembersRequest {
  userIds: string[];
  shareHistory?: boolean;
}

/** `PATCH /conversations/{id}/members/{userId}`. */
export interface ChangeConversationRoleRequest {
  role: ChatRole;
}

/**
 * `POST /conversations/{id}/messages`, with an `Idempotency-Key` from the outbox. `attachments`:
 * up to 10 of the caller's unattached uploads (`POST /uploads`), in display order, descriptions
 * for images only; with attachments `body` may be `''`. They can't be changed once sent.
 */
export interface SendMessageRequest {
  body: string;
  attachments?: AttachmentInput[];
  /** The message this one answers: one of this conversation's that the caller sees, not deleted. */
  replyToId?: string;
}

/**
 * `PATCH /conversations/{id}/messages/{messageId}`: the body of one of your own messages, within
 * 24 hours of sending, under the rules of sending (`''` only when it has attachments).
 */
export interface EditMessageRequest {
  body: string;
}

/**
 * `POST /conversations/{id}/read`, answered with `UnreadCounts`. `upTo`: read up to and including
 * this message (pass the newest one shown); left out, up to the newest. The marker never moves back.
 */
export interface MarkConversationReadRequest {
  upTo?: string;
}

export const CHAT_LIMITS = {
  /** Longest message, in characters (code points) after trimming: the composer's `maxLength`. */
  messageMaxLength: 4000,
  /** Most images and files on one message, as on a post. */
  attachmentsPerMessage: 10,
  /** Longest group name, in characters. */
  nameMaxLength: 80,
  /** Most people in a group, its creator included. */
  maxMembers: 250,
  /** Other people shown on a conversation (`members`). */
  previewMembers: 5,
  /** Messages a minute per person. */
  messagesPerMinute: 60,
  /** Marking conversations read: requests a minute per person. Debounce to once a second. */
  markReadPerMinute: 300,
  /** Unread counts stop here; it stands for "99+". */
  maxUnreadCount: 100,
  /** Longest `lastMessage.excerpt`, in characters, "…" included. */
  excerptMaxLength: 140,
  /** How long after sending its author may edit a message. */
  editWindowHours: 24,
  /** Longest `replyTo.excerpt`, in characters, "…" included. */
  quoteExcerptMaxLength: 140,
  /** Editing and deleting messages: shared with other edits, a minute per person. */
  editsPerMinute: 30,
  /** Reactions: shared with posts' reactions and votes, a minute per person. */
  reactionsPerMinute: 120,
  /** Send `typing.start` at most this often while the composer's text changes (the blocks' `TYPING_SIGNAL_MS`). */
  typingSignalMs: 3000,
  /** Show someone as typing this long after their last `typing.started`. */
  typingTimeoutMs: 6000,
  /** Without input for this long, an app in front says it's no longer in use (`presence.set`). */
  presenceIdleMs: 300_000,
  /** The most people one socket watches with `presence.watch`: those on screen. */
  presenceWatchMax: 50,
} as const;

/** What the caller may do with a message, as the server decides it. */
export interface MessageActions {
  canReply: boolean;
  canReact: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

/**
 * What the caller (`me`, their user ID) may do with `message` in `conversation` at `now` (epoch
 * milliseconds), following the server's rules so web and mobile offer the same menu: nothing on
 * a tombstone; reply and react while they can send; edit their own for 24 hours after sending
 * while they can send; delete their own at any time. The server decides in the end.
 */
export function messageActions(
  message: Pick<ConversationMessage, 'createdAt' | 'deletedAt'> & { author: Pick<UserSummary, 'id'> },
  conversation: Pick<Conversation, 'viewer'>,
  me: string,
  now: number,
): MessageActions {
  if (message.deletedAt !== null) {
    return { canReply: false, canReact: false, canEdit: false, canDelete: false };
  }
  const canSend = conversation.viewer.canSend;
  const own = message.author.id === me;
  const age = now - Date.parse(message.createdAt);
  const withinWindow = age < CHAT_LIMITS.editWindowHours * 60 * 60 * 1000;
  return {
    canReply: canSend,
    canReact: canSend,
    canEdit: own && canSend && withinWindow,
    canDelete: own,
  };
}

/** What a receipt says under the caller's newest message (`receiptWords`). */
export type ReceiptWords = 'Sent' | 'Seen' | 'Seen by everyone' | `Seen by ${number}`;

/**
 * What a receipt says, so web and mobile agree: once everyone it counts among has read it, "Seen"
 * in a one-to-one and "Seen by everyone" in a group; "Seen by 3" when some have; "Sent" while
 * nobody has (or it counts among nobody).
 */
export function receiptWords(
  receipt: Pick<MessageReceipt, 'seenCount' | 'audienceCount'>,
  kind: ConversationKind,
): ReceiptWords {
  const { seenCount, audienceCount } = receipt;
  if (audienceCount > 0 && seenCount >= audienceCount) {
    return kind === 'direct' ? 'Seen' : 'Seen by everyone';
  }
  if (seenCount > 0) return `Seen by ${seenCount}`;
  return 'Sent';
}

/**
 * What to call a conversation: its name; a one-to-one's other person; otherwise its people, as
 * "Ada Lovelace", "Ada Lovelace and Bo Diddley", "Ada Lovelace, Bo Diddley and Cy Twombly", or
 * "Ada Lovelace, Bo Diddley and 3 others". "Only you" once everyone else has left.
 */
export function conversationTitle(
  conversation: Pick<Conversation, 'name' | 'members' | 'memberCount'>,
): string {
  if (conversation.name !== null) return conversation.name;
  const names = conversation.members.map(member => member.user.displayName);
  const others = Math.max(conversation.memberCount - 1, names.length);
  const [first, second, third] = names;
  if (first === undefined) return 'Only you';
  if (second === undefined) return first;
  if (others === 2) return `${first} and ${second}`;
  if (others === 3 && third !== undefined) return `${first}, ${second} and ${third}`;
  return `${first}, ${second} and ${others - 2} others`;
}

/**
 * Why the caller can't send to a conversation, for the composer's `disabledReason`; `null` when
 * they can. Today the one reason is a one-to-one whose other person is deactivated.
 */
export function cannotSendReason(
  conversation: Pick<Conversation, 'kind' | 'members' | 'viewer'>,
): string | null {
  if (conversation.viewer.canSend) return null;
  const other = conversation.kind === 'direct' ? conversation.members[0] : undefined;
  if (other && !other.active) {
    return `${other.user.displayName}’s account is deactivated, so they can’t receive messages.`;
  }
  return 'You can’t send messages in this conversation.';
}

/**
 * Who added someone to a group chat and what they chose, for People (web and mobile): "Added by
 * Ada Lovelace · Chat history shared", "Added by you · New messages only" when `me` (the reader's
 * ID) added them, or the choice alone when who added them isn't known. `null` for people there
 * from the start, and for a history this version doesn't know.
 */
export function memberHistoryLine(
  member: Pick<ConversationMember, 'history' | 'addedBy'>,
  me: string,
): string | null {
  const choice =
    member.history === 'shared'
      ? 'Chat history shared'
      : member.history === 'since_joining'
        ? 'New messages only'
        : null;
  if (choice === null) return null;
  const { addedBy } = member;
  if (addedBy === null) return choice;
  return `Added by ${addedBy.id === me ? 'you' : addedBy.displayName} · ${choice}`;
}

/**
 * The thread's first line, above its oldest message: "You can read messages sent since you joined"
 * for someone added with only new messages; otherwise `null`.
 */
export function threadStartNote(conversation: Pick<Conversation, 'viewer'>): string | null {
  return conversation.viewer.history === 'since_joining'
    ? 'You can read messages sent since you joined'
    : null;
}

/**
 * The people an addition to a group chat brought in, from the server's answer to it (everyone in
 * the conversation now): those asked for (`request.userIds`) whom it lists as added by `adderId`
 * with the history asked for, leaving out anyone known to be in it already (`knownIn`). The server
 * skips people already in it, and they keep who added them and what they chose, so the rest of
 * those asked for were in it already (another admin may have just added them).
 */
export function peopleAdded(
  members: readonly ConversationMember[],
  request: AddConversationMembersRequest,
  { adderId, knownIn = [] }: { adderId: string; knownIn?: readonly string[] },
): ConversationMember[] {
  const history: ChatHistory = request.shareHistory === true ? 'shared' : 'since_joining';
  return members.filter(
    ({ user, addedBy, history: theirs }) =>
      request.userIds.includes(user.id) &&
      !knownIn.includes(user.id) &&
      addedBy?.id === adderId &&
      theirs === history,
  );
}

/**
 * What to say once people are added to a group chat (web and mobile): "Added 3 people to Launch
 * crew.", then "They can read the chat's history." when it was shared with them, and "1 was
 * already in it." for people the server skipped; "Everyone you chose was already in Launch crew."
 * when it added no one. `added` is how many of `request.userIds` it added (`peopleAdded`).
 */
export function addedPeopleMessage(
  title: string,
  request: AddConversationMembersRequest,
  added: number,
): string {
  if (added === 0) return `Everyone you chose was already in ${title}.`;
  const skipped = request.userIds.length - added;
  return [
    `Added ${added} ${added === 1 ? 'person' : 'people'} to ${title}.`,
    request.shareHistory === true ? 'They can read the chat’s history.' : null,
    skipped > 0 ? `${skipped} ${skipped === 1 ? 'was' : 'were'} already in it.` : null,
  ]
    .filter(Boolean)
    .join(' ');
}
