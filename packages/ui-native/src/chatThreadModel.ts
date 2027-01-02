// Pure ChatThread logic (no React Native runtime imports, so it can be unit-tested in Node). The
// web chat thread follows the same rules: grouping, day labels, receipts, typing text, labels and
// announcements read the same on every platform.

import type { ColorPalette } from '@beacon/tokens';
import type { AvatarPhoto } from './avatarModel';
import { combinedLabel } from './componentModel';

export type ChatMessageStatus = 'sending' | 'sent' | 'seen' | 'failed';

export interface ChatMessage {
  id: string;
  authorId: string;
  authorName: string;
  /** The author's photo, over their initials beside the group's first message, as `Avatar` takes it. */
  authorPhoto?: AvatarPhoto | null;
  /** Plain text of the message: for accessible labels and previews. */
  text: string;
  /** ISO 8601. */
  sentAt: string;
  /** Sent by the signed-in person. */
  isOwn: boolean;
  /** Own messages only. */
  status?: ChatMessageStatus;
  /**
   * When it was deleted (ISO 8601): it stays in its place as a tombstone, with its author and time
   * but no text (see `tombstoneText`). Null or left out while it's there.
   */
  deletedAt?: string | null;
  /** A moderator removed it: its tombstone says "Removed by a moderator". */
  removedByModerator?: boolean;
  /**
   * What its attachments are ("Photo", "3 attachments"), when it has some: read after its text in its
   * label and when it arrives, or in place of the text when it has none. The thread draws them under
   * the bubble with `renderAttachments`, and a message with no text then has no bubble.
   */
  attachmentSummary?: string;
  /** When its author last edited it (ISO 8601): "Edited" shows by its time. Null or left out when never. */
  editedAt?: string | null;
  /** The message it answers, at the top of its bubble (Bellatrix); null or left out when it isn't a reply. */
  quote?: ChatMessageQuote | null;
  /**
   * Its reactions, as chips under the bubble, in the order given (only those someone used). Left out
   * or empty for none.
   */
  reactions?: readonly ChatReaction[];
}

/** How a reply's quote shows: as it is, as deleted, or from before the reader's history began. */
export type ChatQuoteState = 'visible' | 'deleted' | 'unavailable';

/**
 * The message a reply quotes, as the reader may see it. Plain text only: it's never drawn as Markdown.
 * An `unavailable` one ("Earlier message") shows nothing it carries.
 */
export interface ChatMessageQuote {
  readonly state: ChatQuoteState;
  /** The quoted message's id, for going to it; left out when `unavailable`. */
  readonly targetId?: string;
  /** Who wrote it; left out when `unavailable`. */
  readonly authorName?: string;
  /** What it said, in plain text (at most 140 characters), when `visible` and it has text. */
  readonly text?: string;
  /** What its attachments are ("Photo", "2 attachments"), when `visible` and it has some. */
  readonly attachmentSummary?: string;
}

/** One reaction people used on a message: a chip under its bubble. */
export interface ChatReaction {
  /** The app's name for it, given back when it's chosen, e.g. "like". */
  readonly type: string;
  /** Drawn with the platform's emoji font, e.g. "👍". */
  readonly emoji: string;
  /** Its name, e.g. "Like". */
  readonly label: string;
  readonly count: number;
  /** The reader's own reaction: the chip is on. */
  readonly isMine: boolean;
}

/** Whether, and how, a message was deleted. */
export type ChatMessageDeletion = Pick<ChatMessage, 'deletedAt' | 'removedByModerator'>;

/** What a moderator's removal leaves in the message's place. */
export const REMOVED_BY_MODERATOR_TEXT = 'Removed by a moderator';
/** What an author's own deletion leaves in the message's place (Bellatrix). */
export const DELETED_TEXT = 'This message was deleted';
/** What the reader's own deletion leaves in its place, for them. */
export const OWN_DELETED_TEXT = 'You deleted this message';

/**
 * What a deleted message says in its place: "Removed by a moderator" when a moderator removed it,
 * otherwise "This message was deleted" (its author deleted it), or "You deleted this message" when
 * it's the reader's own (`isOwn`). Null for a message that's there. The web thread says the same.
 */
export function tombstoneText(message: ChatMessageDeletion & { readonly isOwn?: boolean }): string | null {
  if (message.removedByModerator === true) return REMOVED_BY_MODERATOR_TEXT;
  if (typeof message.deletedAt === 'string' && message.deletedAt !== '') return message.isOwn === true ? OWN_DELETED_TEXT : DELETED_TEXT;
  return null;
}

/** Whether a message was deleted, and shows as a tombstone. */
export function isTombstone(message: ChatMessageDeletion): boolean {
  return tombstoneText(message) !== null;
}

/** A bubble, and a message's attachments, are at most this share of the thread's width inside its padding. */
export const BUBBLE_MAX_WIDTH_RATIO = 0.8;

/**
 * What a message says to screen readers, past its author and time: its text, then what its
 * attachments are ("Sounds good. 2 photos"; "Here you go! File"), or only those for a message with
 * no text ("Photo").
 */
export function spokenContent(message: Pick<ChatMessage, 'text' | 'attachmentSummary'>): string {
  const summary = message.attachmentSummary?.trim() ?? '';
  if (summary === '') return message.text;
  return sentences(message.text, summary);
}

/** `first` then `second` as two sentences ("Sounds good. 2 photos"); either alone when the other is blank. */
function sentences(first: string, second: string): string {
  const text = first.trimEnd();
  if (text.trim() === '') return second;
  if (second.trim() === '') return first;
  return /[.!?…]$/u.test(text) ? `${text} ${second}` : `${text}. ${second}`;
}

/** What shows by a message's time once it's been edited. */
export const EDITED_TEXT = 'Edited';
/** A quote of a deleted message. */
export const QUOTE_DELETED_TEXT = 'Message deleted';
/** A quote of a message from before the reader's history began. */
export const QUOTE_UNAVAILABLE_TEXT = 'Earlier message';

/** Whether the message shows "Edited": its author edited it, and it's still there. */
export function isEdited(message: ChatMessage): boolean {
  return typeof message.editedAt === 'string' && message.editedAt !== '' && !isTombstone(message);
}

/**
 * What a reply's quote shows: who wrote the quoted message (bold) and what it said with what its
 * attachments are, or "Message deleted"; "Earlier message" alone, and nothing it carries, for one
 * from before the reader's history began. `text` is null when there's nothing to say under the title.
 */
export function quoteContent(quote: ChatMessageQuote): { readonly title: string; readonly text: string | null } {
  if (quote.state === 'unavailable') return { title: QUOTE_UNAVAILABLE_TEXT, text: null };
  const title = quote.authorName ?? QUOTE_UNAVAILABLE_TEXT;
  if (quote.state === 'deleted') return { title, text: QUOTE_DELETED_TEXT };
  const text = spokenContent({ text: quote.text ?? '', attachmentSummary: quote.attachmentSummary }).trim();
  return { title, text: text === '' ? null : text };
}

/**
 * A reply's quote in its message's label: "replying to Ben Carter, ‘see you at 3’", "replying to Ben
 * Carter, message deleted", or "replying to an earlier message".
 */
export function quoteLabel(quote: ChatMessageQuote): string {
  if (quote.state === 'unavailable' || quote.authorName === undefined) return 'replying to an earlier message';
  const who = `replying to ${quote.authorName}`;
  if (quote.state === 'deleted') return `${who}, message deleted`;
  const { text } = quoteContent(quote);
  return text === null ? who : `${who}, ‘${text}’`;
}

const count = (value: number) => value.toLocaleString('en-GB');

/** A reaction chip's text: its emoji and count, "👍 3". */
export function reactionChipText(reaction: ChatReaction): string {
  return `${reaction.emoji} ${count(reaction.count)}`;
}

/**
 * A reaction chip's name for screen readers: "Like, 3 people, including you", "Love, 1 person", or
 * "Love, you" when the reader is the only one. Its pressed state says whether it's on.
 */
export function reactionChipLabel(reaction: ChatReaction): string {
  if (reaction.isMine && reaction.count <= 1) return `${reaction.label}, you`;
  const people = reaction.count === 1 ? '1 person' : `${count(reaction.count)} people`;
  return reaction.isMine ? `${reaction.label}, ${people}, including you` : `${reaction.label}, ${people}`;
}

/** The reactions in a message's label, "Reactions: Like 3, including you; Love 1"; null without any. */
export function reactionsLabel(reactions: readonly ChatReaction[] | undefined): string | null {
  const used = (reactions ?? []).filter((reaction) => reaction.count > 0);
  if (used.length === 0) return null;
  const parts = used.map((reaction) => `${reaction.label} ${count(reaction.count)}${reaction.isMine ? ', including you' : ''}`);
  return `Reactions: ${parts.join('; ')}`;
}

/** What can be done with a message, from its actions sheet and as accessibility actions, in this order. */
export type ChatMessageActionKey = 'reply' | 'react' | 'edit' | 'delete' | 'copy' | 'report';

export const CHAT_MESSAGE_ACTION_KEYS: readonly ChatMessageActionKey[] = ['reply', 'react', 'edit', 'delete', 'copy', 'report'];

/**
 * What the reader may do with a message, as the app decides it (`messageActions` in @beacon/core, and
 * Eltanin's rule for reporting). Left out is false.
 */
export interface ChatMessageActions {
  readonly canReply?: boolean;
  readonly canReact?: boolean;
  readonly canEdit?: boolean;
  readonly canDelete?: boolean;
  readonly canReport?: boolean;
}

/** One item of a message's actions. */
export interface ChatMessageActionItem {
  readonly key: ChatMessageActionKey;
  readonly label: string;
  readonly hint?: string;
  readonly destructive?: boolean;
}

const ACTION_COPY: Readonly<Record<ChatMessageActionKey, Omit<ChatMessageActionItem, 'key'>>> = {
  reply: { label: 'Reply' },
  react: { label: 'React', hint: 'Shows the reactions to choose from' },
  edit: { label: 'Edit' },
  delete: { label: 'Delete', hint: 'Asks you to confirm first', destructive: true },
  copy: { label: 'Copy text' },
  report: { label: 'Report', hint: 'Asks why, then tells the moderators' },
};

/**
 * A message's actions, in order: Reply, React, Edit, Delete, Copy text, then Report last. Each shows
 * when the app handles it (`handled`) and the message allows it (`allowed`); Copy text when it has
 * text. A tombstone has none.
 */
export function messageActionItems(
  message: ChatMessage,
  allowed: ChatMessageActions,
  handled: Readonly<Record<ChatMessageActionKey, boolean>>,
): ChatMessageActionItem[] {
  if (isTombstone(message)) return [];
  const permitted: Readonly<Record<ChatMessageActionKey, boolean>> = {
    reply: allowed.canReply === true,
    react: allowed.canReact === true,
    edit: allowed.canEdit === true,
    delete: allowed.canDelete === true,
    copy: message.text.trim() !== '',
    report: allowed.canReport === true,
  };
  return CHAT_MESSAGE_ACTION_KEYS.filter((key) => handled[key] && permitted[key]).map((key) => ({ key, ...ACTION_COPY[key] }));
}

/** The title of a message's actions sheet: "Message from Ada Lovelace", or "Your message". */
export function messageActionsTitle(message: Pick<ChatMessage, 'isOwn' | 'authorName'>): string {
  return message.isOwn ? 'Your message' : `Message from ${message.authorName}`;
}

/**
 * Whether a message's open actions sheet should close because what it's about has gone: the message
 * is a tombstone now (deleted, or removed by a moderator), or it isn't in the thread any more (one on
 * its way takes the server's id once sent). Its items would act on nothing: Copy text on no text.
 */
export function sheetMessageGone(message: Pick<ChatMessage, 'id'>, messages: readonly ChatMessage[]): boolean {
  const current = messages.find((candidate) => candidate.id === message.id);
  return current === undefined || isTombstone(current);
}

/** Which parts of a message the thread draws. */
export interface ChatMessageParts {
  /** The bubble with its text, or the tombstone in its place. */
  readonly bubble: boolean;
  /** Its attachments under the bubble, drawn by the thread's `renderAttachments`. */
  readonly attachments: boolean;
  /**
   * Nothing of the message shows but its attachments (no header above them, no bubble), so the first
   * attachment says whose message it is and when: it's given the message's label.
   */
  readonly labelOnAttachments: boolean;
}

export interface MessagePartsContext {
  /** The message starts its group, so its author and time show above it (with its label). */
  readonly groupStart: boolean;
  /** The thread was given `renderAttachments`. */
  readonly canDrawAttachments: boolean;
}

/**
 * Which parts of a message show: a message with attachments has them under its bubble, and no bubble
 * when it has no text (nor a quote); a deleted one shows only its tombstone. When the thread can't draw
 * attachments, the bubble says what they are instead (its label does too).
 */
export function messageParts(message: ChatMessage, { groupStart, canDrawAttachments }: MessagePartsContext): ChatMessageParts {
  const hasAttachments = !isTombstone(message) && (message.attachmentSummary?.trim() ?? '') !== '' && canDrawAttachments;
  // A reply keeps its bubble for the quote, even with nothing else in it.
  const hasQuote = message.quote !== null && message.quote !== undefined;
  const bubble = !hasAttachments || isTombstone(message) || message.text.trim() !== '' || hasQuote;
  return { bubble, attachments: hasAttachments, labelOnAttachments: hasAttachments && !bubble && !groupStart };
}

/** Messages from one author in a row, each at most this long after the one before it. */
export const GROUP_WINDOW_MS = 5 * 60 * 1000;

/** New messages are read out cut to about this many characters, plus "…". */
export const ANNOUNCEMENT_MAX_LENGTH = 100;

/** The action under a message that wasn't sent. */
export const RETRY_LABEL = 'Try again';

function toDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value);
}

function isValid(date: Date): boolean {
  return !Number.isNaN(date.getTime());
}

/** Whole local calendar days from `a` to `b`, counted on the calendar so clock changes don't matter. */
function calendarDaysBetween(a: Date, b: Date): number {
  const dayA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const dayB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((dayB - dayA) / 86_400_000);
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return isValid(a) && isValid(b) && calendarDaysBetween(a, b) === 0;
}

// Formatters are slow to make on Hermes, so each is made once, when first needed.
let dateFormat: Intl.DateTimeFormat | undefined;
let weekdayFormat: Intl.DateTimeFormat | undefined;
let timeFormat: Intl.DateTimeFormat | undefined;

/**
 * The day separator's label for the local day `date` falls on, seen from `now`: "Today" (also for
 * days ahead of a fast clock), "Yesterday", the weekday ("Monday") for 2 to 6 days ago, otherwise the
 * date in en-GB ("5 Jan 2027"). Empty for an unreadable time.
 */
export function dayLabel(date: Date | string | number, now: Date | number): string {
  const day = toDate(date);
  const today = toDate(now);
  if (!isValid(day) || !isValid(today)) return '';
  const daysAgo = calendarDaysBetween(day, today);
  if (daysAgo <= 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  if (daysAgo >= 2 && daysAgo <= 6) {
    weekdayFormat ??= new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
    return weekdayFormat.format(day);
  }
  dateFormat ??= new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return dateFormat.format(day);
}

/** The local time of day on the 24-hour clock, as in en-GB ("14:05"). Empty for an unreadable time. */
export function formatMessageTime(date: Date | string | number): string {
  const time = toDate(date);
  if (!isValid(time)) return '';
  timeFormat ??= new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return timeFormat.format(time);
}

export interface ChatMessageGroup {
  /** The first message's id, which stays the same as newer messages join the group. */
  readonly key: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly isOwn: boolean;
  readonly messages: readonly ChatMessage[];
}

/**
 * Whether `next` continues the group `previous` is in: same author, same local day, and no earlier
 * than `previous` but at most 5 minutes after it.
 */
function continuesGroup(previous: ChatMessage, next: ChatMessage): boolean {
  if (previous.authorId !== next.authorId) return false;
  const a = new Date(previous.sentAt);
  const b = new Date(next.sentAt);
  const gap = b.getTime() - a.getTime();
  return isSameLocalDay(a, b) && gap >= 0 && gap <= GROUP_WINDOW_MS;
}

/**
 * Consecutive messages (oldest first) grouped by author: a message joins the group before it when it
 * has the same `authorId`, falls on the same local day and is at most 5 minutes (inclusive) after the
 * message before it. A message timed earlier than the one before it, or whose time can't be read,
 * starts a new group, and so does the message `startsGroupId` names (the first unread one).
 */
export function groupMessages(messages: readonly ChatMessage[], startsGroupId?: string): ChatMessageGroup[] {
  const groups: { key: string; authorId: string; authorName: string; isOwn: boolean; messages: ChatMessage[] }[] = [];
  let previous: ChatMessage | undefined;
  for (const message of messages) {
    const current = groups[groups.length - 1];
    if (current !== undefined && previous !== undefined && message.id !== startsGroupId && continuesGroup(previous, message)) {
      current.messages.push(message);
    } else {
      groups.push({ key: message.id, authorId: message.authorId, authorName: message.authorName, isOwn: message.isOwn, messages: [message] });
    }
    previous = message;
  }
  return groups;
}

/** What the receipt under an own message says. */
export function receiptText(status: ChatMessageStatus | undefined): string | null {
  switch (status) {
    case 'sending':
      return 'Sending…';
    case 'sent':
      return 'Sent';
    case 'seen':
      return 'Seen';
    case 'failed':
      return 'Not sent';
    case undefined:
      return null;
  }
}

/** Who's typing, for the line under the last message; null when nobody is. */
export function typingText(names: readonly string[]): string | null {
  const [first, second] = names;
  if (first === undefined) return null;
  if (second === undefined) return `${first} is typing…`;
  if (names.length === 2) return `${first} and ${second} are typing…`;
  return 'Several people are typing…';
}

/** iOS reads the typing line out at most once in this long (Betelgeuse). */
export const TYPING_ANNOUNCEMENT_GAP_MS = 30_000;

/**
 * Whether iOS reads the typing line out, with `AccessibilityInfo` (Android's polite live region says
 * it by itself): when it appears (`previous` null, `next` some words), unless it was last read out
 * (`lastAnnouncedAt`) less than TYPING_ANNOUNCEMENT_GAP_MS before `now`. Not while it stays or
 * changes, nor when it goes: in a lively conversation it would talk over the messages.
 */
export function announcesTyping(previous: string | null, next: string | null, lastAnnouncedAt: number | null, now: number): boolean {
  if (previous !== null || next === null) return false;
  return lastAnnouncedAt === null || now - lastAnnouncedAt >= TYPING_ANNOUNCEMENT_GAP_MS;
}

/**
 * The avatar beside the first message of a group: the author's initials in their own colour, which
 * their account id picks (as everywhere a person's initials show), and their photo over them when
 * the message carries it.
 */
export function messageAvatar(message: Pick<ChatMessage, 'authorId' | 'authorName' | 'authorPhoto'>): {
  readonly name: string;
  readonly id: string;
  readonly photo: AvatarPhoto | null;
} {
  return { name: message.authorName, id: message.authorId, photo: message.authorPhoto ?? null };
}

/**
 * A message's accessible label: "Ada Lovelace, 14:05: text", with what its attachments are after the
 * text or in its place ("…: Sounds good. 2 photos"; see `spokenContent`); own ones are "You, …", plus
 * ", Not sent" when sending failed. An edited one, a reply and one with reactions say so, in the order
 * they show: "Ada Lovelace, 14:05, edited, replying to Ben Carter, ‘see you at 3’: sounds good. 2
 * attachments. Reactions: Like 3, including you". A deleted one reads what its tombstone says, and
 * nothing else: "Ada Lovelace, 14:05: Removed by a moderator".
 */
export function messageLabel(message: ChatMessage): string {
  const who = message.isOwn ? 'You' : message.authorName;
  const tombstone = tombstoneText(message);
  const heading = [who, formatMessageTime(message.sentAt)];
  let content: string;
  if (tombstone !== null) content = tombstone;
  else {
    if (isEdited(message)) heading.push('edited');
    if (message.quote !== null && message.quote !== undefined) heading.push(quoteLabel(message.quote));
    const reactions = reactionsLabel(message.reactions);
    content = reactions === null ? spokenContent(message) : sentences(spokenContent(message), reactions);
  }
  const label = `${heading.join(', ')}: ${content}`;
  return message.isOwn && message.status === 'failed' ? combinedLabel([label, receiptText('failed')]) : label;
}

export interface ChatReceipt {
  readonly text: string;
  /** "Not sent": the row offers "Try again". */
  readonly failed: boolean;
}

export interface ChatDayRow {
  readonly kind: 'day';
  readonly key: string;
  readonly label: string;
}

export interface ChatMessageRow {
  readonly kind: 'message';
  /** The message's id. */
  readonly key: string;
  readonly message: ChatMessage;
  /** The first message of its group: it shows the author's initials, name and time (own ones just the time). */
  readonly groupStart: boolean;
  /** The last message of its group: the next group starts further down. */
  readonly groupEnd: boolean;
  /** "14:05". */
  readonly time: string;
  /** The accessible label of the message. */
  readonly label: string;
  readonly receipt: ChatReceipt | null;
  /** What a deleted message says in place of its bubble (see `tombstoneText`); null for one that's there. */
  readonly tombstone: string | null;
}

/** The line before the first message that was unread when the conversation opened. */
export interface ChatUnreadRow {
  readonly kind: 'unread';
  /** "unread:" and the first unread message's id. */
  readonly key: string;
  /** "Unread messages". */
  readonly label: string;
}

export type ChatThreadRow = ChatDayRow | ChatUnreadRow | ChatMessageRow;

/** What the line before the first unread message says. */
export const UNREAD_LINE_LABEL = 'Unread messages';

/**
 * The first unread message: the first one after `lastReadMessageId` (in `messages`, oldest first)
 * that someone else sent, passing over deleted ones (there's nothing left to read). Undefined without
 * a last read message, when it isn't among the loaded messages (it may be older than what's loaded,
 * or deleted: guessing would draw the line in the wrong place), or when nobody else has written since.
 */
export function firstUnreadMessageId(messages: readonly ChatMessage[], lastReadMessageId: string | undefined): string | undefined {
  if (lastReadMessageId === undefined) return undefined;
  let afterLastRead = false;
  for (const message of messages) {
    if (afterLastRead && !message.isOwn && !isTombstone(message)) return message.id;
    if (message.id === lastReadMessageId) afterLastRead = true;
  }
  return undefined;
}

/**
 * The rows of a thread, oldest first: a day separator before the first message of each local day
 * (labelled against `now`), then the messages with where their group starts and ends. The receipt
 * shows only under the last own message in the thread, except that every failed message keeps its
 * "Not sent"; a deleted message, which keeps its place, group and time, has none. With `firstUnreadId` (see `firstUnreadMessageId`), the "Unread messages" line comes
 * just before that message, after its day's separator, and the message starts a new group, so its
 * author's name and initials show again below the line.
 */
export function threadRows(messages: readonly ChatMessage[], now: Date | number, firstUnreadId?: string): ChatThreadRow[] {
  let lastOwnId: string | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.isOwn === true) {
      lastOwnId = message.id;
      break;
    }
  }

  const rows: ChatThreadRow[] = [];
  let previousDay: Date | undefined;
  for (const group of groupMessages(messages, firstUnreadId)) {
    const first = group.messages[0];
    if (first === undefined) continue;
    const day = new Date(first.sentAt);
    if (previousDay === undefined || !isSameLocalDay(previousDay, day)) {
      // Keyed by the first message of the day, so the key is unique and stable as the day fills up.
      rows.push({ kind: 'day', key: `day:${first.id}`, label: dayLabel(day, now) });
    }
    previousDay = day;
    // The first unread message always starts a group, so it's the group's first.
    if (first.id === firstUnreadId) rows.push({ kind: 'unread', key: `unread:${first.id}`, label: UNREAD_LINE_LABEL });
    group.messages.forEach((message, index) => {
      const tombstone = tombstoneText(message);
      let receipt: ChatReceipt | null = null;
      if (tombstone === null && message.isOwn && message.status === 'failed') receipt = { text: receiptText('failed') ?? '', failed: true };
      else if (tombstone === null && message.isOwn && message.id === lastOwnId) {
        const text = receiptText(message.status);
        receipt = text === null ? null : { text, failed: false };
      }
      rows.push({
        kind: 'message',
        key: message.id,
        message,
        groupStart: index === 0,
        groupEnd: index === group.messages.length - 1,
        time: formatMessageTime(message.sentAt),
        label: messageLabel(message),
        receipt,
        tombstone,
      });
    });
  }
  return rows;
}

/**
 * The messages added at the end of the thread between two renders (oldest first): those after the
 * newest message both lists share. Older messages loaded at the top, and changes to messages already
 * shown, aren't new. When the lists share nothing (another conversation), nothing is new. An empty
 * thread has nothing to compare with: one message arriving counts as new, a whole page as a load.
 */
function appendedMessages(previous: readonly ChatMessage[], next: readonly ChatMessage[]): readonly ChatMessage[] {
  if (previous.length === 0) return next.length === 1 ? next : [];
  const nextIndex = new Map(next.map((message, index) => [message.id, index]));
  // The newest message still in the thread; an own message whose temporary id the server replaced isn't.
  for (let index = previous.length - 1; index >= 0; index -= 1) {
    const id = previous[index]?.id;
    const found = id === undefined ? undefined : nextIndex.get(id);
    if (found !== undefined) {
      const shown = new Set(previous.map((message) => message.id));
      return next.slice(found + 1).filter((message) => !shown.has(message.id));
    }
  }
  return [];
}

// Code points that belong to the character before them (combining marks, variation selectors, skin
// tones, emoji tag characters) or join it to the next (the zero-width joiner).
const EXTENDS = /^[\p{M}\u{FE00}-\u{FE0F}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}\u200D]$/u;
const ZWJ = '\u200D';
const REGIONAL_INDICATOR = /^[\u{1F1E6}-\u{1F1FF}]$/u;

let graphemeSegmenter: Intl.Segmenter | null | undefined;

/** The platform's grapheme segmenter, made once; null where there isn't one (Hermes). */
function platformSegmenter(): Intl.Segmenter | null {
  graphemeSegmenter ??= typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en-GB', { granularity: 'grapheme' }) : null;
  return graphemeSegmenter;
}

/** The text split into characters as people see them, or into code points kept whole where they must be. */
function characters(text: string, segmenter: Intl.Segmenter | null): string[] {
  if (segmenter !== null) return Array.from(segmenter.segment(text), (part) => part.segment);
  return Array.from(text);
}

/**
 * `text` cut to at most `max` characters, then "…"; as it is when it's short enough. Never cuts
 * through an emoji: with `Intl.Segmenter` it counts characters as people see them; without it (as on
 * Hermes) it counts code points and steps back to the start of a joined emoji, a skin tone or a flag.
 */
export function cutText(text: string, max: number, segmenter: Intl.Segmenter | null = platformSegmenter()): string {
  const parts = characters(text, segmenter);
  if (parts.length <= max) return text;
  let cut = max;
  if (segmenter === null) {
    while (cut > 0 && (EXTENDS.test(parts[cut] ?? '') || parts[cut - 1] === ZWJ)) cut -= 1;
    // Flags are pairs of regional indicators: don't keep half of one.
    let indicators = 0;
    while (indicators < cut && REGIONAL_INDICATOR.test(parts[cut - 1 - indicators] ?? '')) indicators += 1;
    if (indicators % 2 === 1 && REGIONAL_INDICATOR.test(parts[cut] ?? '')) cut -= 1;
  }
  return `${parts.slice(0, cut).join('').trimEnd()}…`;
}

/**
 * What to announce when the thread's messages change while it's mounted: the newest message from
 * someone else appended at the end, as "Ada Lovelace: text" (with what its attachments are, as its
 * label says: "Ada Lovelace: Photo"), on one line and cut at 100 characters. When several arrive at once, only the newest is read. Nothing on the first render
 * (`previous` is null), for own messages, deleted ones, or older messages loaded at the top. Announce
 * it queued.
 */
export function newMessageAnnouncement(previous: readonly ChatMessage[] | null, next: readonly ChatMessage[]): string | null {
  if (previous === null) return null;
  const fromOthers = appendedMessages(previous, next).filter((message) => !message.isOwn && !isTombstone(message));
  const newest = fromOthers[fromOthers.length - 1];
  if (newest === undefined) return null;
  return `${newest.authorName}: ${cutText(spokenContent(newest).replace(/\s+/g, ' ').trim(), ANNOUNCEMENT_MAX_LENGTH)}`;
}

/**
 * Whether the person's own message was added at the end between two renders, so the thread should
 * show it even if they'd scrolled up. False on the first render (`previous` is null).
 */
export function appendsOwnMessage(previous: readonly ChatMessage[] | null, next: readonly ChatMessage[]): boolean {
  return previous !== null && appendedMessages(previous, next).some((message) => message.isOwn);
}

/**
 * Whether the thread shows its "New messages" button after the messages change: someone else's message
 * arrived at the end while the reader had scrolled up, or the button was showing already and they
 * haven't come back to the latest message. Never for the reader's own messages (sending one brings
 * them to it), older messages loaded at the top, or the first render (`previous` is null). The web
 * thread has the same button.
 */
export function showsNewMessages(
  wasShowing: boolean,
  previous: readonly ChatMessage[] | null,
  next: readonly ChatMessage[],
  isFollowing: boolean,
): boolean {
  if (isFollowing) return false;
  if (wasShowing) return true;
  return previous !== null && appendedMessages(previous, next).some((message) => !message.isOwn);
}

export interface ChatBubbleColors {
  readonly background: string;
  readonly text: string;
}

/**
 * Bubble colours: other people's messages on gray-100, own ones on the subtle informative tint, both
 * with the normal body text. The tint isn't the accent: the Send button is the view's one accent
 * element (design decision 6).
 */
export function bubbleColors(c: ColorPalette, isOwn: boolean): ChatBubbleColors {
  return { background: isOwn ? c.informativeSubtleBackground : c.gray[100], text: c.bodyText };
}

export interface ChatTombstoneColors {
  /** The dashed outline where the bubble was. */
  readonly border: string;
  /** "Removed by a moderator". */
  readonly text: string;
}

/**
 * A deleted message's tombstone: no fill, only a dashed gray-400 outline in the bubble's shape, and
 * its words in neutral-subdued (Geist Mono `meta`), as on the web. Quiet, and never a colour of its
 * own: it says what happened in words.
 */
export function tombstoneColors(c: ColorPalette): ChatTombstoneColors {
  return { border: c.gray[400], text: c.neutralSubduedContent };
}

export interface ChatQuoteColors {
  /** The rule down its leading edge. */
  readonly rule: string;
  /** Who wrote the quoted message. */
  readonly title: string;
  /** What it said, "Message deleted" or "Earlier message". */
  readonly text: string;
}

/**
 * A reply's quote, inside either bubble: a 2pt rule in gray-600 (at least 3:1 on both bubbles), the
 * author in the body text colour and the excerpt in neutral-subdued (both at least 4.5:1). Neutral,
 * never a colour of its own: which state it's in is said in words.
 */
export function quoteColors(c: ColorPalette): ChatQuoteColors {
  return { rule: c.gray[600], title: c.bodyText, text: c.neutralSubduedContent };
}

export interface ChatThreadColors {
  /** Behind the thread: the base layer. */
  readonly background: string;
  /** Times, receipts, day labels and the typing line (Geist Mono `meta`). */
  readonly meta: string;
  /** "Not sent". */
  readonly failed: string;
  /** "Try again": neutral, never the accent. */
  readonly action: string;
}

export function threadColors(c: ColorPalette): ChatThreadColors {
  return { background: c.backgroundBase, meta: c.detailText, failed: c.negativeContent, action: c.neutralContent };
}

export interface ChatUnreadLineColors {
  /** "Unread messages". */
  readonly text: string;
  /** The rules either side of it. */
  readonly rule: string;
}

/**
 * The "Unread messages" line: neutral, like a day separator, because accent and informative blues
 * are for the primary action, not dividers (Spectrum playbook A19; the Send button is the view's one
 * accent element). It stands apart from a day separator by weight, not hue: its words in
 * neutral-subdued rather than the detail grey, and a 1pt rule in the neutral visual grey (at least
 * 3:1, unlike the border grey) rather than a gray-300 hairline.
 */
export function unreadLineColors(c: ColorPalette): ChatUnreadLineColors {
  return { text: c.neutralSubduedContent, rule: c.neutralVisual };
}

/** How close to the latest message, in points, still counts as being at it. */
export const NEAR_END_DISTANCE = 48;

export interface ScrollMetrics {
  readonly contentOffset: { readonly y: number };
  readonly contentSize: { readonly height: number };
  readonly layoutMeasurement: { readonly height: number };
}

/**
 * Whether a scroll position (a ScrollView scroll event's `nativeEvent`) is at the latest message, or
 * close enough that the thread should keep following new ones.
 */
export function isNearEnd({ contentOffset, contentSize, layoutMeasurement }: ScrollMetrics, distance = NEAR_END_DISTANCE): boolean {
  return contentSize.height - layoutMeasurement.height - contentOffset.y <= distance;
}

export interface LoadOlderState {
  /** Older messages remain to load. */
  readonly hasOlder: boolean;
  /** A page of older messages is on its way. */
  readonly isLoadingOlder: boolean;
  /**
   * The thread has scrolled since it opened at the top and jumped to the latest message, so being at
   * the top now means the person went there.
   */
  readonly hasScrolled: boolean;
  /** The loaded messages don't fill the screen, so there's no scrolling to do first. */
  readonly fitsViewport: boolean;
}

/**
 * Whether reaching the top of the thread should load older messages. The list starts at the top for
 * a moment before it jumps to the latest message; that moment doesn't count.
 */
export function shouldLoadOlder({ hasOlder, isLoadingOlder, hasScrolled, fitsViewport }: LoadOlderState): boolean {
  return hasOlder && !isLoadingOlder && (hasScrolled || fitsViewport);
}

/**
 * The thread's first line (`startNote`, e.g. "You can read messages sent since you joined"), above
 * its oldest message: shown only once no older messages remain, so it never sits above a gap. Null
 * without one. The web thread's rule is the same.
 */
export function startLine(startNote: string | undefined, hasOlder: boolean): string | null {
  return startNote !== undefined && startNote !== '' && !hasOlder ? startNote : null;
}

/** How far below the top of the view, in points, the unread line sits when the thread opens at it. */
export const UNREAD_LINE_INSET = 12;

export interface UnreadLineMetrics {
  /** Where the unread line itself is drawn in the thread's content, from its top. */
  readonly lineOffset: number;
  /** The height of the thread's content. */
  readonly contentHeight: number;
  /** The height of the view the thread scrolls in. */
  readonly viewportHeight: number;
}

/**
 * Where a thread that has an unread line opens: the scroll offset that puts the line 12 points below
 * the top of the view, so the first unread message is the first thing read. Null when everything from
 * there to the latest message fits in the view: then the thread opens at the latest message, as one
 * without a line does.
 */
export function unreadLineScrollOffset(
  { lineOffset, contentHeight, viewportHeight }: UnreadLineMetrics,
  inset = UNREAD_LINE_INSET,
): number | null {
  const latest = Math.max(0, contentHeight - viewportHeight);
  const offset = Math.max(0, lineOffset - inset);
  return offset >= latest ? null : offset;
}

/** What the thread does to show its messages for the first time (see `openingStep`). */
export type OpeningStep =
  /** Not yet: nothing to show, or the unread line and the heights aren't measured. */
  | { readonly kind: 'wait' }
  /** Scroll to this offset, which puts the unread line near the top, and stop following the latest. */
  | { readonly kind: 'offset'; readonly offset: number }
  /** Show the latest message and follow it. */
  | { readonly kind: 'latest' };

export interface OpeningState {
  /** The thread has rows to show. An empty thread waits, and the page that arrives in it opens it. */
  readonly hasRows: boolean;
  /** The thread has an "Unread messages" line. */
  readonly hasLine: boolean;
  /** Where the line itself is drawn in the content (its row's top plus the row's top padding); null until laid out. */
  readonly lineY: number | null;
  /** The content's height; 0 until measured. */
  readonly contentHeight: number;
  /** The height of the view the thread scrolls in; 0 until measured. */
  readonly viewportHeight: number;
}

/**
 * How a thread opens, decided again each time the view, the content or the line's row is laid out,
 * until it has opened: it waits while it's empty; without a line it opens at the latest message
 * straight away (following it as the content grows); with one, it waits until the line's position and
 * both heights are known, then opens with the line 12 points below the top of the view, or at the
 * latest message when everything from the line down fits (`unreadLineScrollOffset`).
 */
export function openingStep({ hasRows, hasLine, lineY, contentHeight, viewportHeight }: OpeningState, inset = UNREAD_LINE_INSET): OpeningStep {
  if (!hasRows) return { kind: 'wait' };
  if (!hasLine) return { kind: 'latest' };
  if (lineY === null || contentHeight <= 0 || viewportHeight <= 0) return { kind: 'wait' };
  const offset = unreadLineScrollOffset({ lineOffset: lineY, contentHeight, viewportHeight }, inset);
  return offset === null ? { kind: 'latest' } : { kind: 'offset', offset };
}

/** Rows drawn at first: a page of messages, so the opening jump to the latest message lands exactly. */
export const INITIAL_ROWS = 50;

/** FlatList's own default for `initialNumToRender`. */
const MIN_INITIAL_ROWS = 10;

/**
 * The thread's FlatList `initialNumToRender`. Until it opens: a page of rows (`INITIAL_ROWS`), or as
 * far as the unread line if that's further, since the jump to the line needs its position; never
 * more rows than there are, nor fewer than 10. FlatList keeps these first rows mounted for good, and
 * older pages load above them, moving the line down, so once the thread has opened the count stays
 * what it was then (`openedWith`): growing with the line would keep every row from the oldest loaded
 * down to the line mounted.
 */
export function initialRowsToRender(rowCount: number, lineIndex: number, openedWith: number | null = null): number {
  if (openedWith !== null) return openedWith;
  return Math.min(Math.max(rowCount, MIN_INITIAL_ROWS), Math.max(INITIAL_ROWS, lineIndex + 1));
}

// Going to a quoted message: screen-reader focus follows once it's there

/** The quiet after the last scroll before focus moves to the quoted message: the scroll has settled. */
export const QUOTE_FOCUS_SETTLE_MS = 250;
/** How often the thread checks meanwhile. */
export const QUOTE_FOCUS_RETRY_MS = 100;
/** How long after going to it the thread stops trying, so focus never jumps there much later. */
export const QUOTE_FOCUS_TIMEOUT_MS = 3000;

export interface QuoteFocusState {
  /** When the thread started going to the message (ms). */
  readonly requestedAt: number;
  readonly now: number;
  /** When the list last scrolled (ms); null when it hasn't since. */
  readonly lastScrollAt: number | null;
  /** The message's row is on screen (the list's viewable items). */
  readonly viewable: boolean;
  /** The message has an element to focus: it's drawn (its bubble, or its first attachment). */
  readonly mounted: boolean;
}

/**
 * Whether to move screen-reader focus to the quoted message the thread is going to: `focus` once it's
 * drawn, on screen and the scroll has been still for `QUOTE_FOCUS_SETTLE_MS` (a scroll that fails
 * over to a jump near it, then scrolls again, keeps it waiting); `give-up` after
 * `QUOTE_FOCUS_TIMEOUT_MS`; `wait` otherwise, to check again.
 */
export function quoteFocusStep({ requestedAt, now, lastScrollAt, viewable, mounted }: QuoteFocusState): 'focus' | 'wait' | 'give-up' {
  const stillSince = Math.max(requestedAt, lastScrollAt ?? requestedAt);
  if (viewable && mounted && now - stillSince >= QUOTE_FOCUS_SETTLE_MS) return 'focus';
  return now - requestedAt >= QUOTE_FOCUS_TIMEOUT_MS ? 'give-up' : 'wait';
}
