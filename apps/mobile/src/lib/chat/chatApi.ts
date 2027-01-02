// Typed calls for chat (Arcturus), compiled against the server's OpenAPI contract as generated into
// @beacon/api (../contract.ts). Every answer is parsed before screens see it: a malformed answer
// becomes an `invalid-response` error instead of a crash while rendering, and one malformed
// conversation, message or attachment in a list is dropped rather than hiding the rest. Live
// messages go through the same parser (routing.ts).

import {
  CHAT_HISTORIES,
  CHAT_ROLES,
  CONVERSATION_KINDS,
  IDEMPOTENCY_KEY_HEADER,
  QUOTE_STATES,
  type AttachmentInput,
  type ChatHistory,
  type ChatRole,
  type Conversation,
  type ConversationKind,
  type ConversationMember,
  type ConversationMembers,
  type ConversationMessage,
  type ConversationMessagePreview,
  type ConversationMessageQuote,
  type ConversationMessagesPage,
  type ConversationViewer,
  type ConversationsPage,
  type Page,
  type QuoteState,
  type ReactionSummary,
  type ReactionType,
  type Reactor,
  type UnreadCounts,
} from '@beacon/core';
import { parseUserSummary } from '../accountsApi';
import { isRecord, type ApiClient, type ApiResult } from '../api';
import { contractPath, type QueryParams, type RequestJson } from '../contract';
import { PEOPLE_PAGE_SIZE, noReactions, parseReactionSummary, parseReactorsPage } from '../engagementApi';
import { parseUnreadCounts } from '../notificationsApi';
import { parseAttachment } from '../mediaApi';
import { nullableText, parseList, wholeNumber } from '../parsing';

/** Conversations asked for at a time (the server's default; it allows up to 50). */
export const CONVERSATIONS_PAGE_SIZE = 20;

/** Messages asked for at a time (the server's default; it allows up to 50). */
export const MESSAGES_PAGE_SIZE = 20;

type ConversationsQuery = QueryParams<'/conversations', 'get'>;
type MessagesQuery = QueryParams<'/conversations/{id}/messages', 'get'>;
type MessageReactorsQuery = QueryParams<'/conversations/{id}/messages/{messageId}/reactions', 'get'>;

/** `GET /conversations`: the person's conversations, latest activity first. `cursor` null for the first page. */
export function listConversations(
  api: ApiClient,
  query: { readonly cursor?: ConversationsQuery['cursor'] | null; readonly limit?: ConversationsQuery['limit'] },
  signal?: AbortSignal,
): Promise<ApiResult<ConversationsPage>> {
  return api.request('GET', contractPath('/conversations'), {
    query: { cursor: query.cursor, limit: query.limit ?? CONVERSATIONS_PAGE_SIZE },
    signal,
    parse: parseConversationsPage,
  });
}

/** `GET /conversations/{id}`: `404` when there's no such conversation the caller is in. */
export function getConversation(api: ApiClient, id: string, signal?: AbortSignal): Promise<ApiResult<Conversation>> {
  return api.request('GET', contractPath('/conversations/{id}', { id }), { signal, parse: parseConversation });
}

/** `POST /conversations/direct`: the pair's one-to-one, made if it didn't exist (`201`) or as it is (`200`). */
export function startDirectConversation(api: ApiClient, userId: string): Promise<ApiResult<Conversation>> {
  const body: RequestJson<'/conversations/direct', 'post'> = { userId };
  return api.request('POST', contractPath('/conversations/direct'), { body, parse: parseConversation });
}

/** `POST /conversations`: a new group, the caller its admin. A blank name is left out. */
export function createConversation(api: ApiClient, memberIds: readonly string[], name: string | null): Promise<ApiResult<Conversation>> {
  const trimmed = name?.trim() ?? '';
  const body: RequestJson<'/conversations', 'post'> = { memberIds: [...memberIds], name: trimmed === '' ? null : trimmed };
  return api.request('POST', contractPath('/conversations'), { body, parse: parseConversation });
}

/** `GET /conversations/{id}/members`: everyone in it, admins first, then by name. */
export function listConversationMembers(api: ApiClient, id: string, signal?: AbortSignal): Promise<ApiResult<ConversationMembers>> {
  return api.request('GET', contractPath('/conversations/{id}/members', { id }), { signal, parse: parseConversationMembers });
}

/**
 * `POST /conversations/{id}/members`, for a group's admins: adds people, answering with everyone in
 * it now (people already in it are skipped). `shareHistory` (Bellatrix) gives everyone added the
 * chat's history, as far back as the caller can read; left out, as `false`, they read only new
 * messages.
 */
export function addConversationMembers(api: ApiClient, id: string, userIds: readonly string[], shareHistory?: boolean): Promise<ApiResult<ConversationMembers>> {
  const body: RequestJson<'/conversations/{id}/members', 'post'> = shareHistory === undefined ? { userIds: [...userIds] } : { userIds: [...userIds], shareHistory };
  return api.request('POST', contractPath('/conversations/{id}/members', { id }), { body, parse: parseConversationMembers });
}

/** `DELETE /conversations/{id}/members/{userId}` with the caller's own ID: leaves a group. */
export function leaveConversation(api: ApiClient, id: string, myId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', contractPath('/conversations/{id}/members/{userId}', { id, userId: myId }));
}

/** `GET /conversations/{id}/messages`: the newest page without `before`, oldest first within it. */
export function listMessages(
  api: ApiClient,
  id: string,
  query: { readonly before?: MessagesQuery['before'] | null; readonly limit?: MessagesQuery['limit'] },
  signal?: AbortSignal,
): Promise<ApiResult<ConversationMessagesPage>> {
  return api.request('GET', contractPath('/conversations/{id}/messages', { id }), {
    query: { before: query.before, limit: query.limit ?? MESSAGES_PAGE_SIZE },
    signal,
    parse: parseMessagesPage,
  });
}

/**
 * `POST /conversations/{id}/messages`. Sending the same `Idempotency-Key` again with the same body,
 * attachments and reply (a retry after a lost answer) returns the message already sent, not a second
 * one. `attachments`: up to 10 of the sender's finished uploads, in display order, with descriptions
 * for images; with some, `body` may be `''`. Left out when there are none. `replyToId`: the message
 * this one answers (Bellatrix), left out when it answers none.
 */
export function sendMessage(
  api: ApiClient,
  id: string,
  body: string,
  idempotencyKey: string,
  attachments: readonly AttachmentInput[] = [],
  replyToId: string | null = null,
): Promise<ApiResult<ConversationMessage>> {
  const request: RequestJson<'/conversations/{id}/messages', 'post'> = {
    body,
    ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
    ...(replyToId !== null ? { replyToId } : {}),
  };
  return api.request('POST', contractPath('/conversations/{id}/messages', { id }), {
    body: request,
    headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    parse: parseConversationMessage,
  });
}

/**
 * `PATCH /conversations/{id}/messages/{messageId}`: a new body for one of the caller's own messages,
 * within 24 hours of sending (`403` with the reason otherwise). Answers with the message as it is now,
 * `editedAt` set; the same body again changes nothing.
 */
export function editMessage(api: ApiClient, id: string, messageId: string, body: string): Promise<ApiResult<ConversationMessage>> {
  const request: RequestJson<'/conversations/{id}/messages/{messageId}', 'patch'> = { body };
  return api.request('PATCH', contractPath('/conversations/{id}/messages/{messageId}', { id, messageId }), { body: request, parse: parseConversationMessage });
}

/** `DELETE /conversations/{id}/messages/{messageId}`: one of the caller's own, for everyone; again changes nothing. */
export function deleteMessage(api: ApiClient, id: string, messageId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', contractPath('/conversations/{id}/messages/{messageId}', { id, messageId }));
}

/** `PUT /conversations/{id}/messages/{messageId}/reaction`: the caller's reaction, replacing any other. */
export function setMessageReaction(api: ApiClient, id: string, messageId: string, type: ReactionType): Promise<ApiResult<ReactionSummary>> {
  const request: RequestJson<'/conversations/{id}/messages/{messageId}/reaction', 'put'> = { type };
  return api.request('PUT', contractPath('/conversations/{id}/messages/{messageId}/reaction', { id, messageId }), {
    body: request,
    parse: parseReactionSummary,
  });
}

/** `DELETE /conversations/{id}/messages/{messageId}/reaction`: takes the caller's reaction back. */
export function removeMessageReaction(api: ApiClient, id: string, messageId: string): Promise<ApiResult<ReactionSummary>> {
  return api.request('DELETE', contractPath('/conversations/{id}/messages/{messageId}/reaction', { id, messageId }), { parse: parseReactionSummary });
}

/** `GET /conversations/{id}/messages/{messageId}/reactions`: who reacted, newest first; `type` filters. */
export function listMessageReactors(
  api: ApiClient,
  id: string,
  messageId: string,
  query: { readonly type?: MessageReactorsQuery['type'] | null; readonly cursor?: string | null; readonly limit?: number },
  signal?: AbortSignal,
): Promise<ApiResult<Page<Reactor>>> {
  const params: MessageReactorsQuery = { type: query.type ?? undefined, cursor: query.cursor ?? undefined, limit: query.limit ?? PEOPLE_PAGE_SIZE };
  return api.request('GET', contractPath('/conversations/{id}/messages/{messageId}/reactions', { id, messageId }), {
    query: params,
    signal,
    parse: parseReactorsPage,
  });
}

/** `POST /conversations/{id}/read`: read up to and including `upTo` (the newest shown). The counts after. */
export function markConversationRead(api: ApiClient, id: string, upTo: string): Promise<ApiResult<UnreadCounts>> {
  const body: RequestJson<'/conversations/{id}/read', 'post'> = { upTo };
  return api.request('POST', contractPath('/conversations/{id}/read', { id }), { body, parse: parseUnreadCounts });
}

// Parsing

function isKind(value: unknown): value is ConversationKind {
  return typeof value === 'string' && (CONVERSATION_KINDS as readonly string[]).includes(value);
}

function isRole(value: unknown): value is ChatRole {
  return typeof value === 'string' && (CHAT_ROLES as readonly string[]).includes(value);
}

/**
 * What someone can read (Bellatrix), read leniently: a word this version doesn't know, or none (an
 * older server), reads as `from_start`, so a later value never drops a person.
 */
function parseHistory(value: unknown): ChatHistory {
  return typeof value === 'string' && (CHAT_HISTORIES as readonly string[]).includes(value) ? (value as ChatHistory) : 'from_start';
}

export function parseConversationMember(data: unknown): ConversationMember | undefined {
  if (!isRecord(data) || !isRole(data.role) || typeof data.joinedAt !== 'string' || typeof data.active !== 'boolean') return undefined;
  const user = parseUserSummary(data.user);
  // Who added them (Bellatrix): nobody known when it's missing or malformed.
  const addedBy = data.addedBy === null || data.addedBy === undefined ? null : (parseUserSummary(data.addedBy) ?? null);
  return user === undefined
    ? undefined
    : { user, role: data.role, joinedAt: data.joinedAt, active: data.active, history: parseHistory(data.history), addedBy };
}

/** Everyone in a conversation. Malformed people are dropped. */
function parseConversationMembers(data: unknown): ConversationMembers | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseConversationMember);
  return items === undefined ? undefined : { items };
}

export function parseConversationMessage(data: unknown): ConversationMessage | undefined {
  if (
    !isRecord(data) ||
    typeof data.id !== 'string' ||
    typeof data.conversationId !== 'string' ||
    typeof data.body !== 'string' ||
    typeof data.createdAt !== 'string'
  ) {
    return undefined;
  }
  const author = parseUserSummary(data.author);
  // A tombstone's fields (Eltanin); a message without them is one that's there.
  const deletedAt = nullableText(data.deletedAt);
  const removedByModerator = data.removedByModerator ?? false;
  // Attachments (Bellatrix): a message without them has none. Read leniently: a malformed one is
  // dropped and the message kept, so its text and other attachments still show.
  const attachments = parseList(data.attachments, parseAttachment) ?? [];
  // Replies, reactions and edits (Bellatrix part 4): a message without them is none of those, and
  // a malformed quote or summary reads as none rather than dropping the message.
  const replyTo = parseQuote(data.replyTo);
  const reactions = parseReactionSummary(data.reactions) ?? noReactions();
  const editedAt = nullableText(data.editedAt) ?? null;
  if (author === undefined || deletedAt === undefined || typeof removedByModerator !== 'boolean') return undefined;
  return {
    id: data.id,
    conversationId: data.conversationId,
    author,
    body: data.body,
    attachments,
    replyTo,
    reactions,
    createdAt: data.createdAt,
    editedAt,
    deletedAt,
    removedByModerator,
  };
}

function isQuoteState(value: unknown): value is QuoteState {
  return typeof value === 'string' && (QUOTE_STATES as readonly string[]).includes(value);
}

/**
 * A reply's quote, or `null` for none. A state this app doesn't know, or a malformed quote, reads
 * as `unavailable`: it shows "Earlier message" and nothing about it.
 */
function parseQuote(data: unknown): ConversationMessageQuote | null {
  if (data === null || data === undefined) return null;
  const unavailable: ConversationMessageQuote = { state: 'unavailable', id: null, author: null, excerpt: null, attachmentCount: 0 };
  if (!isRecord(data) || !isQuoteState(data.state) || data.state === 'unavailable') return unavailable;
  const id = nullableText(data.id);
  const author = parseUserSummary(data.author);
  const excerpt = nullableText(data.excerpt);
  const attachmentCount = wholeNumber(data.attachmentCount);
  if (typeof id !== 'string' || author === undefined || excerpt === undefined || attachmentCount === undefined) return unavailable;
  return data.state === 'deleted'
    ? { state: 'deleted', id, author, excerpt: null, attachmentCount: 0 }
    : { state: 'visible', id, author, excerpt, attachmentCount };
}

function parsePreview(data: unknown): ConversationMessagePreview | null | undefined {
  if (data === null || data === undefined) return null;
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.createdAt !== 'string') return undefined;
  const author = parseUserSummary(data.author);
  const excerpt = nullableText(data.excerpt);
  // As on messages (Eltanin): a preview without them is of a message that's there.
  const deletedAt = nullableText(data.deletedAt);
  const removedByModerator = data.removedByModerator ?? false;
  // As on messages (Bellatrix): a preview without a count is of a message without attachments.
  const attachmentCount = data.attachmentCount === undefined ? 0 : wholeNumber(data.attachmentCount);
  if (author === undefined || excerpt === undefined || deletedAt === undefined || typeof removedByModerator !== 'boolean' || attachmentCount === undefined) {
    return undefined;
  }
  return { id: data.id, author, excerpt, attachmentCount, createdAt: data.createdAt, deletedAt, removedByModerator };
}

function parseViewer(data: unknown): ConversationViewer | undefined {
  if (!isRecord(data)) return undefined;
  const { canSend, canRename, canManageMembers, canLeave } = data;
  if (typeof canSend !== 'boolean' || typeof canRename !== 'boolean' || typeof canManageMembers !== 'boolean' || typeof canLeave !== 'boolean') {
    return undefined;
  }
  return { canSend, canRename, canManageMembers, canLeave, history: parseHistory(data.history) };
}

/** A conversation. Malformed members are dropped; anything else malformed drops the conversation. */
export function parseConversation(data: unknown): Conversation | undefined {
  if (
    !isRecord(data) ||
    typeof data.id !== 'string' ||
    !isKind(data.kind) ||
    typeof data.createdAt !== 'string' ||
    typeof data.lastActivityAt !== 'string'
  ) {
    return undefined;
  }
  const name = nullableText(data.name);
  const members = parseList(data.members, parseConversationMember);
  const memberCount = wholeNumber(data.memberCount);
  const lastMessage = parsePreview(data.lastMessage);
  const unreadCount = wholeNumber(data.unreadCount);
  const lastReadMessageId = nullableText(data.lastReadMessageId);
  const viewer = parseViewer(data.viewer);
  if (
    name === undefined ||
    members === undefined ||
    memberCount === undefined ||
    lastMessage === undefined ||
    unreadCount === undefined ||
    lastReadMessageId === undefined ||
    viewer === undefined
  ) {
    return undefined;
  }
  return {
    id: data.id,
    kind: data.kind,
    name,
    members,
    memberCount,
    lastMessage,
    unreadCount,
    lastReadMessageId,
    createdAt: data.createdAt,
    lastActivityAt: data.lastActivityAt,
    viewer,
  };
}

function parseConversationsPage(data: unknown): ConversationsPage | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseConversation);
  const nextCursor = nullableText(data.nextCursor);
  return items === undefined || nextCursor === undefined ? undefined : { items, nextCursor };
}

function parseMessagesPage(data: unknown): ConversationMessagesPage | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseConversationMessage);
  const olderCursor = nullableText(data.olderCursor);
  return items === undefined || olderCursor === undefined ? undefined : { items, olderCursor };
}
