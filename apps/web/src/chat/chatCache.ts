import {
  CHAT_LIMITS,
  type Conversation,
  type ConversationMessage,
  type UnreadCounts
} from '@beacon/core';
import {notifyManager, type QueryClient} from '@tanstack/react-query';
import {
  chatKeys,
  type ConversationsData,
  listedConversations,
  type MessagesData
} from '../lib/chat';
import {notificationKeys} from '../lib/notifications';

// Writes to the chat caches that sending, marking read and realtime events share. Callers that can
// race with fetches on their way wrap them in writeOverFetches.

/** Whether the conversation's page is open (its messages are observed) in a tab that's visible. */
export function isConversationShown(queryClient: QueryClient, conversationId: string): boolean {
  const query = queryClient.getQueryCache().find({
    queryKey: chatKeys.messages(conversationId),
    exact: true
  });
  return (query?.getObserversCount() ?? 0) > 0 && document.visibilityState === 'visible';
}

/**
 * Adds `message` to its conversation's cached messages, in ID order (UUIDv7s follow time), once:
 * nothing changes if it's there already or the messages aren't loaded (loading will bring it).
 * Says whether it added it.
 */
export function addMessage(queryClient: QueryClient, message: ConversationMessage): boolean {
  const key = chatKeys.messages(message.conversationId);
  const data = queryClient.getQueryData<MessagesData>(key);
  const newest = data?.pages[0];
  if (!data || !newest) return false;
  if (data.pages.some(page => page.items.some(item => item.id === message.id))) return false;
  const items = [...newest.items];
  const after = items.findLastIndex(item => item.id < message.id);
  items.splice(after + 1, 0, message);
  queryClient.setQueryData<MessagesData>(key, {
    ...data,
    pages: [{...newest, items}, ...data.pages.slice(1)]
  });
  return true;
}

/** The conversation as the cached list has it, if it does. */
export function listedConversation(
  queryClient: QueryClient,
  conversationId: string
): Conversation | undefined {
  const data = queryClient.getQueryData<ConversationsData>(chatKeys.list());
  return listedConversations(data).find(conversation => conversation.id === conversationId);
}

/**
 * Changes the conversation in the cached list, moving it to the top when `toTop` (it has the
 * latest activity). Returns it as it was, or undefined when the list doesn't have it.
 */
export function patchListed(
  queryClient: QueryClient,
  conversationId: string,
  change: (conversation: Conversation) => Conversation,
  {toTop = false}: {toTop?: boolean} = {}
): Conversation | undefined {
  const data = queryClient.getQueryData<ConversationsData>(chatKeys.list());
  const before = listedConversations(data).find(item => item.id === conversationId);
  if (!data || !before) return undefined;
  const after = change(before);
  let pages = data.pages.map(page => ({
    ...page,
    items: toTop
      ? page.items.filter(item => item.id !== conversationId)
      : page.items.map(item => (item.id === conversationId ? after : item))
  }));
  const first = pages[0];
  if (toTop && first) pages = [{...first, items: [after, ...first.items]}, ...pages.slice(1)];
  queryClient.setQueryData<ConversationsData>(chatKeys.list(), {...data, pages});
  return before;
}

/** Changes the cached conversation, if it's cached. */
export function patchConversation(
  queryClient: QueryClient,
  conversationId: string,
  change: (conversation: Conversation) => Conversation
): void {
  const key = chatKeys.conversation(conversationId);
  const cached = queryClient.getQueryData<Conversation>(key);
  if (cached) queryClient.setQueryData<Conversation>(key, change(cached));
}

/** How a message was deleted: when, and whether a moderator removed it. */
export interface MessageRemoval {
  deletedAt: string;
  removedByModerator: boolean;
}

/** `message` deleted: a tombstone in its place, its author and time kept and its body gone. */
export function tombstoneOf(
  message: ConversationMessage,
  removal: MessageRemoval
): ConversationMessage {
  return {...message, body: '', ...removal};
}

/**
 * The cached messages with `messageId` as a tombstone; the same data when it isn't there, or was
 * deleted already.
 */
export function messagesWithRemoval(
  data: MessagesData,
  messageId: string,
  removal: MessageRemoval
): MessagesData {
  const isLive = (item: ConversationMessage) => item.id === messageId && item.deletedAt === null;
  const at = data.pages.findIndex(page => page.items.some(isLive));
  const page = data.pages[at];
  if (!page) return data;
  const items = page.items.map(item => (isLive(item) ? tombstoneOf(item, removal) : item));
  return {...data, pages: data.pages.with(at, {...page, items})};
}

/**
 * The conversation without its last message's excerpt when that's the deleted message (the
 * server's preview of a deleted message is null); the same conversation otherwise.
 */
export function withoutExcerptOf(conversation: Conversation, messageId: string): Conversation {
  const last = conversation.lastMessage;
  if (last?.id !== messageId || last.excerpt === null) return conversation;
  return {...conversation, lastMessage: {...last, excerpt: null}};
}

/**
 * A message was deleted (so far only by a moderator: Eltanin's `message.updated`). It becomes a
 * tombstone in its place in the conversation's cached messages, and where it's the conversation's
 * last message, the cached list and conversation lose its excerpt. Nothing else moves: not its
 * place, the conversation's last activity, or its unread count (the server still counts it).
 * Only what's cached changes. Every way a deletion arrives comes through here.
 */
export function applyRemoval(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
  removal: MessageRemoval
): void {
  const key = chatKeys.messages(conversationId);
  const data = queryClient.getQueryData<MessagesData>(key);
  const removed = data && messagesWithRemoval(data, messageId, removal);
  const preview = (conversation: Conversation) => withoutExcerptOf(conversation, messageId);
  const listed = listedConversation(queryClient, conversationId);
  const open = queryClient.getQueryData<Conversation>(chatKeys.conversation(conversationId));
  notifyManager.batch(() => {
    if (removed !== data) queryClient.setQueryData<MessagesData>(key, removed);
    if (listed && preview(listed) !== listed) patchListed(queryClient, conversationId, preview);
    if (open && preview(open) !== open) patchConversation(queryClient, conversationId, preview);
  });
}

export interface ArrivalOptions {
  /** Sent by the signed-in person (here or on another device). */
  isOwn: boolean;
  /** Its conversation is on screen, so the reader sees it (and it will be marked read). */
  isShown: boolean;
  /** The list's excerpt of it (see `loadExcerpt`). */
  excerpt: string | null;
}

/**
 * A message's excerpt for the list, as the server makes it. The Markdown parser it needs is loaded
 * here, when a message first arrives, rather than with the app frame.
 */
export async function loadExcerpt(message: ConversationMessage): Promise<string | null> {
  const {excerptOf} = await import('./body');
  return excerptOf(message);
}

/**
 * A message was sent: the cached list gets it as its conversation's last message, with that
 * conversation first, one more unread for someone else's message while it isn't shown, or none
 * for the reader's own (sending marks read). Returns whether the Chat badge's count may have
 * changed: someone else's message where nothing was known to be unread, or the reader's own where
 * something was. A conversation the list doesn't have has it invalidated.
 */
export function messageArrived(
  queryClient: QueryClient,
  message: ConversationMessage,
  {isOwn, isShown, excerpt}: ArrivalOptions
): boolean {
  const {conversationId} = message;
  const lastMessage = {
    id: message.id,
    author: message.author,
    excerpt,
    createdAt: message.createdAt,
    deletedAt: message.deletedAt,
    removedByModerator: message.removedByModerator
  };
  const counts = !isOwn && !isShown;
  let before: Conversation | undefined;
  notifyManager.batch(() => {
    before = patchListed(
      queryClient,
      conversationId,
      conversation => ({
        ...conversation,
        lastMessage,
        lastActivityAt: message.createdAt,
        ...(isOwn
          ? {unreadCount: 0, lastReadMessageId: message.id}
          : counts
            ? {unreadCount: Math.min(conversation.unreadCount + 1, CHAT_LIMITS.maxUnreadCount)}
            : {})
      }),
      {toTop: true}
    );
    if (isOwn) {
      patchConversation(queryClient, conversationId, conversation => ({
        ...conversation,
        unreadCount: 0,
        lastReadMessageId: message.id
      }));
    }
  });
  if (!before) {
    void queryClient.invalidateQueries({queryKey: chatKeys.list(), exact: true});
    return isOwn || counts;
  }
  return isOwn ? before.unreadCount > 0 : counts && before.unreadCount === 0;
}

/** The server answered a mark-read with these counts: the badge and the conversation take them. */
export function markedRead(
  queryClient: QueryClient,
  conversationId: string,
  upTo: string,
  counts: UnreadCounts
): void {
  const read = (conversation: Conversation): Conversation => ({
    ...conversation,
    unreadCount: 0,
    lastReadMessageId: upTo
  });
  notifyManager.batch(() => {
    queryClient.setQueryData<UnreadCounts>(notificationKeys.unreadCounts(), counts);
    patchListed(queryClient, conversationId, read);
    patchConversation(queryClient, conversationId, read);
  });
}

/**
 * The reader is no longer in the conversation: it leaves the list, and what's cached of it goes.
 * If its page is open, the page's queries are refetched instead, and find it isn't available.
 */
export function forgetConversation(queryClient: QueryClient, conversationId: string): void {
  const data = queryClient.getQueryData<ConversationsData>(chatKeys.list());
  if (data && listedConversations(data).some(item => item.id === conversationId)) {
    queryClient.setQueryData<ConversationsData>(chatKeys.list(), {
      ...data,
      pages: data.pages.map(page => ({
        ...page,
        items: page.items.filter(item => item.id !== conversationId)
      }))
    });
  }
  const keys = [
    chatKeys.conversation(conversationId),
    chatKeys.messages(conversationId),
    chatKeys.members(conversationId)
  ];
  for (const queryKey of keys) {
    queryClient.removeQueries({queryKey, exact: true, type: 'inactive'});
    void queryClient.invalidateQueries({queryKey, exact: true, type: 'active'});
  }
  // Messages still on their way there fail by themselves; none are kept for later.
  queryClient.removeQueries({queryKey: chatKeys.outbox(conversationId), type: 'inactive'});
}
