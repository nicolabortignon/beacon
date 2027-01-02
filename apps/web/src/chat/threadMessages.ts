import {
  type Attachment,
  attachmentSummary,
  type Block,
  type ConversationMessage,
  type ConversationMessageQuote,
  type UserSummary
} from '@beacon/core';
import {type MessagesData, messagesInOrder} from '../lib/chat';
import type {ChatMessage, ChatQuote} from '../ui/chat';
import {parsedBody} from './body';
import type {OutboxEntry} from './outbox';

/**
 * What ChatThread shows: its messages, their bodies parsed, for `renderBody`, and their images and
 * files, for `renderAttachments`.
 */
export interface ThreadContent {
  messages: ChatMessage[];
  /** Each message's Beacon Markdown, parsed, by the thread's message id. */
  blocks: ReadonlyMap<string, Block[]>;
  /** Each message's attachments, in display order, by the thread's message id. */
  attachments: ReadonlyMap<string, readonly Attachment[]>;
  /** The server's messages by id, for what the reader may do with them (none on their way). */
  sources: ReadonlyMap<string, ConversationMessage>;
}

/**
 * What a message's attachments come to in words, by their kinds ("Photo", "2 files", "3
 * attachments"), for a message that has some; nothing for one that hasn't.
 */
function summarised(attachments: readonly Attachment[]): Pick<ChatMessage, 'attachmentSummary'> {
  const summary = attachmentSummary(
    attachments.length,
    attachments.map(attachment => attachment.kind)
  );
  return summary === null ? {} : {attachmentSummary: summary};
}

/**
 * A reply's quote as the thread shows it: the quoted message's author ("You" for the reader's
 * own), its excerpt and what its attachments come to while it's there; its author only once it's
 * deleted; nothing at all for one from before the reader joined.
 */
export function quoteOf(quote: ConversationMessageQuote, readerId: string): ChatQuote {
  if (quote.state === 'unavailable' || quote.id === null) return {state: 'unavailable'};
  const authorName = quote.author?.id === readerId ? 'You' : (quote.author?.displayName ?? '');
  if (quote.state === 'deleted') return {state: 'deleted', targetId: quote.id, authorName};
  const summary = attachmentSummary(quote.attachmentCount);
  return {
    state: 'visible',
    targetId: quote.id,
    authorName,
    text: quote.excerpt ?? '',
    ...(summary === null ? {} : {attachmentSummary: summary})
  };
}

/**
 * A message from the server, as ChatThread shows it: the reader's own count as sent; when it was
 * edited, the quote of what it answers and its reactions, when it has them. A deleted one says
 * how, for its tombstone, and has nothing else (as the server sends it).
 */
export function chatMessageOf(message: ConversationMessage, readerId: string): ChatMessage {
  const isOwn = message.author.id === readerId;
  const {deletedAt, removedByModerator, editedAt, replyTo, reactions} = message;
  const isDeleted = deletedAt !== null || removedByModerator;
  return {
    id: message.id,
    authorId: message.author.id,
    authorName: message.author.displayName,
    authorPhoto: message.author.photo,
    text: isDeleted ? '' : parsedBody(message).text,
    ...(isDeleted ? {} : summarised(message.attachments)),
    sentAt: message.createdAt,
    isOwn,
    ...(isOwn ? {status: 'sent' as const} : {}),
    ...(isDeleted ? {deletedAt, removedByModerator} : {}),
    ...(!isDeleted && editedAt ? {editedAt} : {}),
    ...(!isDeleted && replyTo ? {quote: quoteOf(replyTo, readerId)} : {}),
    ...(!isDeleted && reactions.total > 0 ? {reactions} : {})
  };
}

/** A message the reader is sending, or that failed, as ChatThread shows it. */
export function outboxMessageOf(
  entry: OutboxEntry,
  reader: Pick<UserSummary, 'id' | 'displayName'>
): ChatMessage {
  return {
    id: entry.id,
    authorId: reader.id,
    authorName: reader.displayName,
    text: parsedBody(entry).text,
    ...summarised(entry.attachments),
    sentAt: entry.createdAt,
    isOwn: true,
    status: entry.status,
    ...(entry.replyTo ? {quote: quoteOf(entry.replyTo, reader.id)} : {})
  };
}

/**
 * The thread: the cached messages, oldest first, then the reader's messages on their way or not
 * sent, in the order written, with their attachments (the outbox's as uploaded).
 */
export function threadContent(
  data: MessagesData | undefined,
  outbox: readonly OutboxEntry[],
  reader: Pick<UserSummary, 'id' | 'displayName'>
): ThreadContent {
  const messages: ChatMessage[] = [];
  const blocks = new Map<string, Block[]>();
  const attachments = new Map<string, readonly Attachment[]>();
  const sources = new Map<string, ConversationMessage>();
  for (const message of messagesInOrder(data)) {
    messages.push(chatMessageOf(message, reader.id));
    blocks.set(message.id, parsedBody(message).blocks);
    attachments.set(message.id, message.attachments);
    sources.set(message.id, message);
  }
  for (const entry of outbox) {
    messages.push(outboxMessageOf(entry, reader));
    blocks.set(entry.id, parsedBody(entry).blocks);
    attachments.set(entry.id, entry.attachments);
  }
  return {messages, blocks, attachments, sources};
}
