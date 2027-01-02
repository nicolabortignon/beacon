import type {components} from '@beacon/api';
import {
  type Conversation,
  type ConversationMessage,
  type ConversationMessagesPage,
  type ConversationsPage,
  IDEMPOTENCY_KEY_HEADER,
  type ReactionType,
  type SendMessageRequest
} from '@beacon/core';
import {type InfiniteData, infiniteQueryOptions, queryOptions} from '@tanstack/react-query';
import {api, contractData} from './api';

type Schemas = components['schemas'];

/** Conversations and messages asked for at a time: the server's default. */
export const CHAT_PAGE_SIZE = 20;

/** How often an open chat page checks for changes while the realtime stream isn't live. */
export const CHAT_REFRESH_MS = 60_000;

/**
 * Beacon's chat API (Arcturus), typed from the server's OpenAPI contract (@beacon/api). Only a
 * conversation's members can read it or learn that it exists: anything else answers 404. Writes
 * carry the CSRF header (see lib/api.ts); sending carries an Idempotency-Key from the outbox.
 */
export const chatApi = {
  /** The caller's conversations, latest activity first. */
  list: ({cursor}: {cursor?: string | null}, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/conversations', {
        params: {query: {cursor: cursor || undefined, limit: CHAT_PAGE_SIZE}},
        signal
      })
    ),
  /** A new group, the caller as its admin. */
  create: (body: Schemas['CreateConversationRequest']) =>
    contractData(api.POST('/api/v1/conversations', {body})),
  /** The caller's one-to-one with `userId`: the one there is, or a new one. */
  startDirect: (userId: string) =>
    contractData(api.POST('/api/v1/conversations/direct', {body: {userId}})),
  get: (id: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/conversations/{id}', {params: {path: {id}}, signal})),
  /** Everyone in it: admins first, then by name. */
  members: (id: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/conversations/{id}/members', {params: {path: {id}}, signal})),
  /**
   * Adds people to a group (admins), answering everyone in it. With `shareHistory: true` they can
   * read its history, as far back as the caller can; left out, only messages sent from now on.
   */
  addMembers: (id: string, body: Schemas['AddConversationMembersRequest']) =>
    contractData(api.POST('/api/v1/conversations/{id}/members', {params: {path: {id}}, body})),
  /** Leaves a group (with the caller's own ID), or removes someone from it (admins). */
  removeMember: (id: string, userId: string) =>
    contractData(
      api.DELETE('/api/v1/conversations/{id}/members/{userId}', {params: {path: {id, userId}}})
    ),
  /** The newest page without `before`; oldest first within a page. */
  messages: (id: string, {before}: {before?: string | null}, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/conversations/{id}/messages', {
        params: {path: {id}, query: {before: before || undefined, limit: CHAT_PAGE_SIZE}},
        signal
      })
    ),
  /**
   * Sending the same key and message again returns the message already sent. `attachments`: the
   * caller's uploads, in order; with them `body` may be `''`.
   */
  send: (id: string, request: SendMessageRequest, idempotencyKey: string) =>
    contractData(
      api.POST('/api/v1/conversations/{id}/messages', {
        params: {path: {id}, header: {[IDEMPOTENCY_KEY_HEADER]: idempotencyKey}},
        body: request
      })
    ),
  /** A new body for one of the caller's messages, within 24 hours of sending. */
  edit: (id: string, messageId: string, body: string) =>
    contractData(
      api.PATCH('/api/v1/conversations/{id}/messages/{messageId}', {
        params: {path: {id, messageId}},
        body: {body}
      })
    ),
  /** Deletes one of the caller's messages for everyone: it stays as a tombstone. */
  remove: (id: string, messageId: string) =>
    contractData(
      api.DELETE('/api/v1/conversations/{id}/messages/{messageId}', {
        params: {path: {id, messageId}}
      })
    ),
  /** Sets the caller's reaction to a message, replacing any other. Answers the reactions now. */
  setReaction: (id: string, messageId: string, type: ReactionType) =>
    contractData(
      api.PUT('/api/v1/conversations/{id}/messages/{messageId}/reaction', {
        params: {path: {id, messageId}},
        body: {type}
      })
    ),
  clearReaction: (id: string, messageId: string) =>
    contractData(
      api.DELETE('/api/v1/conversations/{id}/messages/{messageId}/reaction', {
        params: {path: {id, messageId}}
      })
    ),
  /** Who reacted to a message, newest first; `type` keeps one reaction. */
  reactors: (
    id: string,
    messageId: string,
    {type, cursor}: {type?: ReactionType | null; cursor?: string | null},
    signal?: AbortSignal
  ) =>
    contractData(
      api.GET('/api/v1/conversations/{id}/messages/{messageId}/reactions', {
        params: {
          path: {id, messageId},
          query: {type: type ?? undefined, cursor: cursor || undefined}
        },
        signal
      })
    ),
  /** Read up to and including `upTo` (the newest shown). Answers the caller's unread counts. */
  markRead: (id: string, upTo: string) =>
    contractData(
      api.POST('/api/v1/conversations/{id}/read', {params: {path: {id}}, body: {upTo}})
    )
};

/**
 * Query keys. Everything the server says about chat sits under `all`, so one invalidation (after a
 * `resync`) brings it all up to date. The outbox holds what the reader is sending, which only this
 * tab knows, so it sits elsewhere: invalidating chat never touches it.
 */
export const chatKeys = {
  all: ['chat'] as const,
  list: () => ['chat', 'list'] as const,
  conversation: (id: string) => ['chat', 'conversation', id] as const,
  messages: (id: string) => ['chat', 'messages', id] as const,
  members: (id: string) => ['chat', 'members', id] as const,
  outboxes: ['chat-outbox'] as const,
  outbox: (id: string) => ['chat-outbox', id] as const
};

/** The list as cached: pages latest activity first. */
export type ConversationsData = InfiniteData<ConversationsPage, string | null>;

/** A conversation's messages as cached: the newest page first, each page oldest first. */
export type MessagesData = InfiniteData<ConversationMessagesPage, string | null>;

export const conversationsQuery = infiniteQueryOptions({
  queryKey: chatKeys.list(),
  queryFn: ({pageParam, signal}) => chatApi.list({cursor: pageParam}, signal),
  initialPageParam: null as string | null,
  getNextPageParam: page => page.nextCursor
});

export function conversationQuery(id: string) {
  return queryOptions({
    queryKey: chatKeys.conversation(id),
    queryFn: ({signal}) => chatApi.get(id, signal)
  });
}

/** Each next page is older: `olderCursor` names the oldest message of the page before. */
export function messagesQuery(id: string) {
  return infiniteQueryOptions({
    queryKey: chatKeys.messages(id),
    queryFn: ({pageParam, signal}) => chatApi.messages(id, {before: pageParam}, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.olderCursor
  });
}

export function conversationMembersQuery(id: string) {
  return queryOptions({
    queryKey: chatKeys.members(id),
    queryFn: ({signal}) => chatApi.members(id, signal)
  });
}

/** The conversations in the cached list, in its order. */
export function listedConversations(data: ConversationsData | undefined): Conversation[] {
  return data?.pages.flatMap(page => page.items) ?? [];
}

/** The cached messages, oldest first. */
export function messagesInOrder(data: MessagesData | undefined): ConversationMessage[] {
  return data ? data.pages.toReversed().flatMap(page => page.items) : [];
}

/** The newest cached message, if any. */
export function newestMessage(data: MessagesData | undefined): ConversationMessage | undefined {
  return data?.pages[0]?.items.at(-1);
}
