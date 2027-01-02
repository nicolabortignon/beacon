// The reader's conversations, without React: one store for the whole app, which the Chat tab shows
// and the realtime routing keeps up to date whether the tab has been opened or not. Pages load as in
// other lists (pagedList.ts); on top of that, a first page checked quietly, messages arriving (the
// conversation moves to the top with its new preview and unread count), a message removed (its
// preview says so), marking read, a conversation fetched again, and one the reader left. Pure, so
// it can be unit-tested in Node.

import { CHAT_LIMITS, type Conversation, type ConversationMessage, type Page } from '@beacon/core';
import { createListReducer, initialListState, type ListAction, type ListState } from '../pagedList';
import { isNewerId, messageText, type MessageRemoval } from './model';

/** How often the Chat tab checks its first page while it's in view and the stream isn't live. */
export const CONVERSATIONS_REFRESH_MS = 60_000;

export type ConversationsState = ListState<Conversation>;

export type ConversationsAction =
  | ListAction<Conversation>
  /** The first page fetched again in the background. */
  | { readonly type: 'checked'; readonly page: Page<Conversation> }
  /**
   * A message was sent in it. `counts`: someone else's, still there, in a conversation the reader
   * isn't looking at, so it adds one to the unread count. The reader's own marks it read (sending
   * does). One deleted by the time it came (a replayed event) previews as removed.
   */
  | { readonly type: 'message'; readonly message: ConversationMessage; readonly own: boolean; readonly counts: boolean }
  /**
   * A message in it was deleted (a moderator removed it): when it's the last message, its preview
   * loses its excerpt and says how, as the server's does. Nothing moves, and the unread count is left
   * to a fetch (the routing asks for one).
   */
  | { readonly type: 'removal'; readonly conversationId: string; readonly messageId: string; readonly removal: MessageRemoval }
  /** Read up to this message, here or by replying. */
  | { readonly type: 'read'; readonly conversationId: string; readonly upTo: string }
  /** Fetched again (or made): put in its place by its last activity. */
  | { readonly type: 'fetched'; readonly conversation: Conversation }
  /** The reader left or was removed. */
  | { readonly type: 'removed'; readonly conversationId: string };

const listReducer = createListReducer<Conversation>((conversation) => conversation.id);

/** Whether the first page is there: loaded once, whatever has happened since. */
export function isListLoaded(state: ConversationsState): boolean {
  return state.request !== 'search' || state.status === 'done';
}

/** Latest activity first, then by ID, as the server orders them. */
function comesBefore(a: Conversation, b: Conversation): boolean {
  const timeA = Date.parse(a.lastActivityAt);
  const timeB = Date.parse(b.lastActivityAt);
  if (timeA !== timeB) return timeA > timeB;
  return a.id > b.id;
}

const CONTROL = /\p{Cc}/u;
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/u;

/**
 * A message's excerpt as the server makes it for the list (the web app's rules too): its plain text
 * on one line, without control characters or bidi embeddings, overrides and isolates, at most 140
 * characters, the last being "…". Null when no text is left.
 */
export function excerptOf(body: string): string | null {
  const kept: string[] = [];
  let space = false;
  for (const character of messageText(body)) {
    if (/\s/u.test(character)) {
      space = true;
      continue;
    }
    if (CONTROL.test(character) || BIDI_CONTROLS.test(character)) continue;
    if (space && kept.length > 0) kept.push(' ');
    space = false;
    kept.push(character);
    if (kept.length > CHAT_LIMITS.excerptMaxLength) break;
  }
  if (kept.length === 0) return null;
  if (kept.length <= CHAT_LIMITS.excerptMaxLength) return kept.join('');
  kept.length = CHAT_LIMITS.excerptMaxLength - 1;
  // A space or zero-width joiner would be left dangling before the ellipsis.
  while (kept.at(-1) === ' ' || kept.at(-1) === '\u200D') kept.pop();
  return `${kept.join('')}…`;
}

/** The unread count once one more message has come: it stops at 100, which stands for "99+". */
function oneMoreUnread(count: number): number {
  return Math.min(count + 1, CHAT_LIMITS.maxUnreadCount);
}

/**
 * A conversation put where it belongs by its last activity. Not when it sorts below everything
 * loaded while there's more to load (it'll come with its page), nor an empty one-to-one, which the
 * server doesn't list until its first message.
 */
function placed(state: ConversationsState, conversation: Conversation): ConversationsState {
  const others = state.items.filter((item) => item.id !== conversation.id);
  if (conversation.kind === 'direct' && conversation.lastMessage === null) {
    return others.length === state.items.length ? state : { ...state, items: others };
  }
  const index = others.findIndex((item) => comesBefore(conversation, item));
  if (index === -1 && state.nextCursor !== null) return others.length === state.items.length ? state : { ...state, items: others };
  const at = index === -1 ? others.length : index;
  return { ...state, items: [...others.slice(0, at), conversation, ...others.slice(at)] };
}

/**
 * The conversations loaded further down than a checked first page, kept under it: those after its
 * last. None when the page is the whole list, or when it doesn't reach those loaded (that would
 * leave a gap of conversations never shown).
 */
function keptUnderCheck(items: readonly Conversation[], page: Page<Conversation>): readonly Conversation[] {
  const last = page.items[page.items.length - 1];
  const newestLoaded = items[0];
  if (last === undefined || page.nextCursor === null || newestLoaded === undefined || comesBefore(last, newestLoaded)) return [];
  const inPage = new Set(page.items.map((conversation) => conversation.id));
  return items.filter((conversation) => !inPage.has(conversation.id) && comesBefore(last, conversation));
}

export function conversationsReducer(state: ConversationsState, action: ConversationsAction): ConversationsState {
  switch (action.type) {
    case 'checked': {
      if (!isListLoaded(state) || (state.request === 'refresh' && state.status === 'loading')) return state;
      const { page } = action;
      const further = keptUnderCheck(state.items, page);
      const cleared = state.status === 'error' && state.request !== 'load-more' ? { status: 'done' as const, error: null } : {};
      return { ...state, ...cleared, items: [...page.items, ...further], nextCursor: further.length > 0 ? state.nextCursor : page.nextCursor };
    }
    case 'message': {
      const { message, own, counts } = action;
      const current = state.items.find((item) => item.id === message.conversationId);
      if (current === undefined || !isNewerId(message.id, current.lastMessage?.id)) return state;
      let next: Conversation = {
        ...current,
        lastMessage: {
          id: message.id,
          author: message.author,
          excerpt: message.deletedAt === null ? excerptOf(message.body) : null,
          createdAt: message.createdAt,
          deletedAt: message.deletedAt,
          removedByModerator: message.removedByModerator,
        },
        lastActivityAt: message.createdAt,
      };
      if (own) next = { ...next, unreadCount: 0, lastReadMessageId: message.id };
      else if (counts) next = { ...next, unreadCount: oneMoreUnread(current.unreadCount) };
      return { ...state, items: [next, ...state.items.filter((item) => item.id !== current.id)] };
    }
    case 'removal': {
      const current = state.items.find((item) => item.id === action.conversationId);
      const last = current?.lastMessage;
      if (current === undefined || last === null || last === undefined || last.id !== action.messageId || last.deletedAt !== null) return state;
      const { deletedAt, removedByModerator } = action.removal;
      const next: Conversation = { ...current, lastMessage: { ...last, excerpt: null, deletedAt, removedByModerator } };
      return { ...state, items: state.items.map((item) => (item === current ? next : item)) };
    }
    case 'read': {
      const current = state.items.find((item) => item.id === action.conversationId);
      if (current === undefined || (current.unreadCount === 0 && !isNewerId(action.upTo, current.lastReadMessageId))) return state;
      const lastReadMessageId = isNewerId(action.upTo, current.lastReadMessageId) ? action.upTo : current.lastReadMessageId;
      return { ...state, items: state.items.map((item) => (item === current ? { ...current, unreadCount: 0, lastReadMessageId } : item)) };
    }
    case 'fetched':
      return isListLoaded(state) ? placed(state, action.conversation) : state;
    case 'removed':
      return state.items.some((item) => item.id === action.conversationId)
        ? { ...state, items: state.items.filter((item) => item.id !== action.conversationId) }
        : state;
    default:
      return listReducer(state, action);
  }
}

// The store

export interface ConversationsStore {
  /** The latest state. The same object until it changes. */
  readonly snapshot: () => ConversationsState;
  /** Called whenever the state changes. Returns the unsubscribe function. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Applies an action; false when it changed nothing. */
  readonly dispatch: (action: ConversationsAction) => boolean;
  /** A conversation the list has loaded. */
  readonly find: (id: string) => Conversation | undefined;
  /** Conversations may have changed on the server (`resync`, back in the foreground): the list checks its first page. */
  readonly invalidate: () => void;
  /** Called on `invalidate`. Returns the unsubscribe function. */
  readonly onInvalidate: (listener: () => void) => () => void;
  /** Signed out: the conversations were someone else's. */
  readonly clear: () => void;
}

export function createConversationsStore(): ConversationsStore {
  let state: ConversationsState = initialListState<Conversation>();
  const listeners = new Set<() => void>();
  const invalidations = new Set<() => void>();
  const subscribeTo = (set: Set<() => void>) => (listener: () => void) => {
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  };
  const write = (next: ConversationsState): boolean => {
    if (next === state) return false;
    state = next;
    for (const listener of [...listeners]) listener();
    return true;
  };
  return {
    snapshot: () => state,
    subscribe: subscribeTo(listeners),
    dispatch: (action) => write(conversationsReducer(state, action)),
    find: (id) => state.items.find((item) => item.id === id),
    invalidate: () => {
      for (const listener of [...invalidations]) listener();
    },
    onInvalidate: subscribeTo(invalidations),
    // A new request id, so answers to requests made before can't land.
    clear: () => void write({ ...initialListState<Conversation>(), requestId: state.requestId + 1 }),
  };
}

/** The app's one store. */
export const conversationsStore: ConversationsStore = createConversationsStore();
