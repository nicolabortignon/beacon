import {
  CHAT_LIMITS,
  type Conversation,
  type ConversationMessage,
  type ConversationMessageQuote,
  type ReactionSummary,
  type UnreadCounts
} from '@beacon/core';
import {notifyManager, type QueryClient} from '@tanstack/react-query';
import {
  chatKeys,
  type ConversationsData,
  listedConversations,
  type MessagesData,
  messagesInOrder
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

/** A summary with no reactions, as a tombstone has. */
const NO_REACTIONS: ReactionSummary = {
  counts: {like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0},
  total: 0,
  viewerReaction: null
};

/**
 * `message` deleted: a tombstone in its place, as the server has it: its author and time kept, and
 * its body, attachments, quote and reactions gone.
 */
export function tombstoneOf(
  message: ConversationMessage,
  removal: MessageRemoval
): ConversationMessage {
  return {
    ...message,
    body: '',
    attachments: [],
    replyTo: null,
    reactions: NO_REACTIONS,
    ...removal
  };
}

/**
 * The cached messages with each changed by `change`; the same data (and the same pages) where
 * nothing changes. `change` returns the message itself to leave it.
 */
export function mapMessages(
  data: MessagesData,
  change: (message: ConversationMessage) => ConversationMessage
): MessagesData {
  let changed = false;
  const pages = data.pages.map(page => {
    let pageChanged = false;
    const items = page.items.map(item => {
      const next = change(item);
      if (next !== item) pageChanged = true;
      return next;
    });
    if (!pageChanged) return page;
    changed = true;
    return {...page, items};
  });
  return changed ? {...data, pages} : data;
}

/** A quote of a message that was deleted since: its ID and author, nothing of what it said. */
function deletedQuote(quote: ConversationMessageQuote): ConversationMessageQuote {
  return {...quote, state: 'deleted', excerpt: null, attachmentCount: 0};
}

/**
 * The cached messages with `messageId` as a tombstone, and the quotes of it saying it was
 * deleted; the same data when it isn't there, or was deleted already.
 */
export function messagesWithRemoval(
  data: MessagesData,
  messageId: string,
  removal: MessageRemoval
): MessagesData {
  return mapMessages(data, item => {
    if (item.id === messageId) return item.deletedAt === null ? tombstoneOf(item, removal) : item;
    const quote = item.replyTo;
    return quote?.id === messageId && quote.state === 'visible'
      ? {...item, replyTo: deletedQuote(quote)}
      : item;
  });
}

/** A message on its way that may quote another: an outbox entry (see outbox.ts). */
interface QuotingEntry {
  replyTo?: ConversationMessageQuote | null;
}

/**
 * The outbox's entries with their quotes of `messageId` saying it was deleted; the same entries
 * when none quotes it.
 */
function outboxWithRemoval<T extends QuotingEntry>(entries: readonly T[], messageId: string) {
  let changed = false;
  const next = entries.map(entry => {
    const quote = entry.replyTo;
    if (quote?.id !== messageId || quote.state !== 'visible') return entry;
    changed = true;
    return {...entry, replyTo: deletedQuote(quote)};
  });
  return changed ? next : entries;
}

/** What deleting a message changes in the caches, to put back if the server refuses it. */
export interface RemovalSnapshot {
  message: ConversationMessage;
  /** The quotes of it, by the ID of the message quoting it. */
  quotes: ReadonlyMap<string, ConversationMessageQuote>;
  /** The list's and the open conversation's preview of it, where it's the last message. */
  listedPreview?: Conversation['lastMessage'];
  openPreview?: Conversation['lastMessage'];
}

/** What deleting `messageId` would change, if it's cached and not deleted already. */
export function removalSnapshot(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string
): RemovalSnapshot | undefined {
  const messages = messagesInOrder(
    queryClient.getQueryData<MessagesData>(chatKeys.messages(conversationId))
  );
  const message = messages.find(item => item.id === messageId);
  if (!message || message.deletedAt !== null) return undefined;
  const quotes = new Map<string, ConversationMessageQuote>();
  for (const item of messages) {
    if (item.replyTo?.id === messageId) quotes.set(item.id, item.replyTo);
  }
  const previewOf = (conversation: Conversation | undefined) =>
    conversation?.lastMessage?.id === messageId ? conversation.lastMessage : undefined;
  return {
    message,
    quotes,
    listedPreview: previewOf(listedConversation(queryClient, conversationId)),
    openPreview: previewOf(
      queryClient.getQueryData<Conversation>(chatKeys.conversation(conversationId))
    )
  };
}

/**
 * Puts back what deleting a message changed, from `snapshot`: the message in its place, its
 * quotes, and the previews, unless something newer has replaced them meanwhile.
 */
export function undoRemoval(
  queryClient: QueryClient,
  conversationId: string,
  {message, quotes, listedPreview, openPreview}: RemovalSnapshot
): void {
  const key = chatKeys.messages(conversationId);
  const data = queryClient.getQueryData<MessagesData>(key);
  const restored =
    data &&
    mapMessages(data, item => {
      if (item.id === message.id) return item.deletedAt !== null ? message : item;
      const quote = quotes.get(item.id);
      return quote && item.replyTo?.id === message.id && item.replyTo.state === 'deleted'
        ? {...item, replyTo: quote}
        : item;
    });
  const putBack =
    (preview: Conversation['lastMessage'] | undefined) =>
    (conversation: Conversation): Conversation =>
      preview && conversation.lastMessage?.id === message.id
        ? {...conversation, lastMessage: preview}
        : conversation;
  notifyManager.batch(() => {
    if (restored !== data) queryClient.setQueryData<MessagesData>(key, restored);
    if (listedPreview) patchListed(queryClient, conversationId, putBack(listedPreview));
    if (openPreview) patchConversation(queryClient, conversationId, putBack(openPreview));
  });
}

/** What an edit changes, as `message.updated` says. */
export interface MessageEdit {
  messageId: string;
  body: string;
  /** Its plain-text excerpt, for quotes and the list's preview. */
  excerpt: string | null;
  editedAt: string;
}

/**
 * The cached messages with an edit: the message's body and when it was edited (unless it was
 * deleted meanwhile), and the excerpt in the quotes of it that still show it.
 */
export function messagesWithEdit(data: MessagesData, edit: MessageEdit): MessagesData {
  return mapMessages(data, item => {
    if (item.id === edit.messageId) {
      if (item.deletedAt !== null) return item;
      if (item.body === edit.body && item.editedAt === edit.editedAt) return item;
      return {...item, body: edit.body, editedAt: edit.editedAt};
    }
    const quote = item.replyTo;
    return quote?.id === edit.messageId && quote.state === 'visible' && quote.excerpt !== edit.excerpt
      ? {...item, replyTo: {...quote, excerpt: edit.excerpt}}
      : item;
  });
}

/** The conversation with its last message's excerpt from an edit, when the edit is to it. */
function withEditedPreview(conversation: Conversation, edit: MessageEdit): Conversation {
  const last = conversation.lastMessage;
  if (last?.id !== edit.messageId || last.deletedAt !== null || last.excerpt === edit.excerpt) {
    return conversation;
  }
  return {...conversation, lastMessage: {...last, excerpt: edit.excerpt}};
}

/**
 * A message was edited (`message.updated`, or the reader's own edit): its body and "Edited" in
 * the conversation's cached messages, the excerpt in quotes of it, and the preview where it's
 * the conversation's last message. Nothing moves, and nothing becomes unread.
 */
export function applyEdit(queryClient: QueryClient, conversationId: string, edit: MessageEdit): void {
  const key = chatKeys.messages(conversationId);
  const data = queryClient.getQueryData<MessagesData>(key);
  const edited = data && messagesWithEdit(data, edit);
  const preview = (conversation: Conversation) => withEditedPreview(conversation, edit);
  const listed = listedConversation(queryClient, conversationId);
  const open = queryClient.getQueryData<Conversation>(chatKeys.conversation(conversationId));
  notifyManager.batch(() => {
    if (edited !== data) queryClient.setQueryData<MessagesData>(key, edited);
    if (listed && preview(listed) !== listed) patchListed(queryClient, conversationId, preview);
    if (open && preview(open) !== open) patchConversation(queryClient, conversationId, preview);
  });
}

/** The cached message, if it's loaded. */
export function cachedMessage(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string
): ConversationMessage | undefined {
  const data = queryClient.getQueryData<MessagesData>(chatKeys.messages(conversationId));
  return messagesInOrder(data).find(message => message.id === messageId);
}

/** Changes the cached message, if it's loaded and `change` changes it. */
export function patchMessage(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
  change: (message: ConversationMessage) => ConversationMessage
): void {
  const key = chatKeys.messages(conversationId);
  const data = queryClient.getQueryData<MessagesData>(key);
  if (!data) return;
  const next = mapMessages(data, item => (item.id === messageId ? change(item) : item));
  if (next !== data) queryClient.setQueryData<MessagesData>(key, next);
}

/**
 * The key of the reader's reaction to a message being changed from this tab (see
 * posts/engagement/localChanges.ts): live counts wait for it to settle.
 */
export const messageReactionKey = (messageId: string) => `reaction:message:${messageId}`;

/**
 * The conversation with its last message's preview removed when that's the deleted message, as
 * the server has it: no excerpt, and when and how it was deleted. The same conversation otherwise,
 * or when the preview says so already.
 */
export function withRemovedPreview(
  conversation: Conversation,
  messageId: string,
  removal: MessageRemoval
): Conversation {
  const last = conversation.lastMessage;
  if (last?.id !== messageId || last.deletedAt !== null) return conversation;
  return {...conversation, lastMessage: {...last, excerpt: null, ...removal}};
}

/**
 * Whether `messageId` may be one the reader hadn't read in the cached conversation: it comes after
 * their last read message, while the conversation has unread messages, and isn't known to be their
 * own. Undefined when neither the list nor the conversation is cached.
 */
export function mayBeUnread(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
  readerId: string
): boolean | undefined {
  const conversation =
    listedConversation(queryClient, conversationId) ??
    queryClient.getQueryData<Conversation>(chatKeys.conversation(conversationId));
  if (!conversation) return undefined;
  const {unreadCount, lastReadMessageId, lastMessage} = conversation;
  if (unreadCount === 0 || (lastReadMessageId !== null && messageId <= lastReadMessageId)) {
    return false;
  }
  const cached = queryClient.getQueryData<MessagesData>(chatKeys.messages(conversationId));
  const author =
    messagesInOrder(cached).find(message => message.id === messageId)?.author ??
    (lastMessage?.id === messageId ? lastMessage.author : undefined);
  return author?.id !== readerId;
}

/**
 * A message was deleted (so far only by a moderator: Eltanin's `message.deleted`). It becomes a
 * tombstone in its place in the conversation's cached messages, and where it's the conversation's
 * last message, the cached list and conversation show its preview as removed. Nothing moves: not
 * its place or the conversation's last activity. Unread counts aren't guessed at here: the server
 * doesn't count deleted messages, so the routing has them fetched again when this one may have
 * been unread (`mayBeUnread`). Replies still in the outbox show their quote of it as deleted. Only
 * what's cached changes. Every way a deletion arrives comes through here.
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
  // Replies still on their way show "Message deleted" too.
  const outboxKey = chatKeys.outbox(conversationId);
  const outbox = queryClient.getQueryData<readonly QuotingEntry[]>(outboxKey);
  const quoting = outbox && outboxWithRemoval(outbox, messageId);
  const preview = (conversation: Conversation) =>
    withRemovedPreview(conversation, messageId, removal);
  const listed = listedConversation(queryClient, conversationId);
  const open = queryClient.getQueryData<Conversation>(chatKeys.conversation(conversationId));
  notifyManager.batch(() => {
    if (removed !== data) queryClient.setQueryData<MessagesData>(key, removed);
    if (quoting !== outbox) queryClient.setQueryData(outboxKey, quoting);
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
 * A message was sent: the cached list and the cached conversation get it as its last message
 * (the list with that conversation first), one more unread for someone else's message while it
 * isn't shown, or none for the reader's own (sending marks read). One that was deleted by the time
 * it arrived (a replayed event brings the message as it is now) is its tombstone, with no excerpt,
 * and isn't unread: the server doesn't count it. Returns whether the Chat badge's count may have
 * changed: someone else's message where nothing was known to be unread, or the reader's own where
 * something was. A conversation the list doesn't have has it invalidated.
 */
export function messageArrived(
  queryClient: QueryClient,
  message: ConversationMessage,
  {isOwn, isShown, excerpt}: ArrivalOptions
): boolean {
  const {conversationId} = message;
  const isDeleted = message.deletedAt !== null;
  const lastMessage = {
    id: message.id,
    author: message.author,
    excerpt: isDeleted ? null : excerpt,
    attachmentCount: isDeleted ? 0 : message.attachments.length,
    createdAt: message.createdAt,
    deletedAt: message.deletedAt,
    removedByModerator: message.removedByModerator
  };
  const counts = !isOwn && !isShown && !isDeleted;
  const arrived = (conversation: Conversation): Conversation => ({
    ...conversation,
    lastMessage,
    lastActivityAt: message.createdAt,
    ...(isOwn
      ? {unreadCount: 0, lastReadMessageId: message.id}
      : counts
        ? {unreadCount: Math.min(conversation.unreadCount + 1, CHAT_LIMITS.maxUnreadCount)}
        : {})
  });
  let before: Conversation | undefined;
  notifyManager.batch(() => {
    before = patchListed(queryClient, conversationId, arrived, {toTop: true});
    // The conversation's page reads its own copy: what it says about its last message (whether
    // there's a history to share, for one) follows the list's.
    patchConversation(queryClient, conversationId, arrived);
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
