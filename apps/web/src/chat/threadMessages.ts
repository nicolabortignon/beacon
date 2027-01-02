import type {Block, ConversationMessage, UserSummary} from '@beacon/core';
import {type MessagesData, messagesInOrder} from '../lib/chat';
import type {ChatMessage} from '../ui/chat';
import {parsedBody} from './body';
import type {OutboxEntry} from './outbox';

/** What ChatThread shows: its messages, and their bodies parsed, for `renderBody`. */
export interface ThreadContent {
  messages: ChatMessage[];
  /** Each message's Beacon Markdown, parsed, by the thread's message id. */
  blocks: ReadonlyMap<string, Block[]>;
}

/**
 * A message from the server, as ChatThread shows it. The reader's own count as sent. A deleted one
 * says how, for its tombstone, and has no text.
 */
export function chatMessageOf(message: ConversationMessage, readerId: string): ChatMessage {
  const isOwn = message.author.id === readerId;
  const {deletedAt, removedByModerator} = message;
  const isDeleted = deletedAt !== null || removedByModerator;
  return {
    id: message.id,
    authorId: message.author.id,
    authorName: message.author.displayName,
    authorPhoto: message.author.photo,
    text: isDeleted ? '' : parsedBody(message).text,
    sentAt: message.createdAt,
    isOwn,
    ...(isOwn ? {status: 'sent' as const} : {}),
    ...(isDeleted ? {deletedAt, removedByModerator} : {})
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
    sentAt: entry.createdAt,
    isOwn: true,
    status: entry.status
  };
}

/**
 * The thread: the cached messages, oldest first, then the reader's messages on their way or not
 * sent, in the order written.
 */
export function threadContent(
  data: MessagesData | undefined,
  outbox: readonly OutboxEntry[],
  reader: Pick<UserSummary, 'id' | 'displayName'>
): ThreadContent {
  const messages: ChatMessage[] = [];
  const blocks = new Map<string, Block[]>();
  for (const message of messagesInOrder(data)) {
    messages.push(chatMessageOf(message, reader.id));
    blocks.set(message.id, parsedBody(message).blocks);
  }
  for (const entry of outbox) {
    messages.push(outboxMessageOf(entry, reader));
    blocks.set(entry.id, parsedBody(entry).blocks);
  }
  return {messages, blocks};
}
