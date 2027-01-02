import type {Conversation, ConversationMember} from '@beacon/core';
import {type QueryClient, useQuery, useQueryClient} from '@tanstack/react-query';
import {useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore} from 'react';
import {chatKeys, conversationMembersQuery, type MessagesData} from '../lib/chat';
import {LiveContext} from '../live/context';
import {type ConversationItem, typingText} from '../ui/chat';
import {conversationItem, otherPerson} from './conversationItem';
import {WATCH_PRIORITY} from './presence';

// Typing and presence for chat's screens (Betelgeuse), from the stores the app frame's realtime
// connection keeps (chat/typing.ts, chat/presence.ts; live/LiveUpdates.tsx). Outside the frame,
// or before the connection exists, nobody types and nobody is active.

const NOBODY: readonly string[] = Object.freeze([]);
const NO_SUBSCRIPTION = () => () => {};

/** Who is typing in a conversation now (user IDs, the first to start first), kept live. */
export function useTypists(conversationId: string): readonly string[] {
  const {typing} = useContext(LiveContext);
  return useSyncExternalStore(
    typing?.subscribe ?? NO_SUBSCRIPTION,
    () => typing?.typists(conversationId) ?? NOBODY
  );
}

/** Who is typing in any conversation (for the list), drawn again when anyone starts or stops. */
export function useTyping(): (conversationId: string) => readonly string[] {
  const {typing} = useContext(LiveContext);
  const version = useSyncExternalStore(
    typing?.subscribe ?? NO_SUBSCRIPTION,
    () => typing?.version() ?? 0
  );
  return useCallback(
    (conversationId: string) => typing?.typists(conversationId) ?? NOBODY,
    // A new function whenever anyone starts or stops, so what's derived from it follows.
    [typing, version]
  );
}

/** Whether a colleague is active in Beacon now, drawn again as anyone's presence changes. */
export function usePresence(): (userId: string) => boolean {
  const {presence} = useContext(LiveContext);
  const version = useSyncExternalStore(
    presence?.subscribe ?? NO_SUBSCRIPTION,
    () => presence?.version() ?? 0
  );
  return useCallback(
    (userId: string) => presence?.isActive(userId) ?? false,
    // A new function whenever anyone's presence changes, so what's derived from it follows.
    [presence, version]
  );
}

/**
 * Watches the presence of these people, shown on screen, while the component is mounted, the
 * open conversation's (`WATCH_PRIORITY.conversation`) before the list's. The tab watches everyone
 * every part of the page asks for, up to 50 (chat/presence.ts).
 */
export function useWatchPresence(userIds: readonly string[], priority: number): void {
  const {presence} = useContext(LiveContext);
  const key = userIds.join(' ');
  useEffect(() => {
    if (!presence || key === '') return;
    return presence.watch(key.split(' '), priority);
  }, [presence, key, priority]);
}

/**
 * The typing signals for the composer of one conversation: `start` says `typing.start` (the
 * composer calls it at most every 3 seconds, and never for an empty draft), `stop` says
 * `typing.stop`, only after a start that went out. Nothing goes while the connection is down
 * (the realtime client drops it). Leaving the conversation stops.
 */
export function useTypingSignals(conversationId: string): {start: () => void; stop: () => void} {
  const {client} = useContext(LiveContext);
  const isTyping = useRef(false);
  const start = useCallback(() => {
    if (client?.send({type: 'typing.start', data: {conversationId}})) isTyping.current = true;
  }, [client, conversationId]);
  const stop = useCallback(() => {
    if (!isTyping.current) return;
    isTyping.current = false;
    client?.send({type: 'typing.stop', data: {conversationId}});
  }, [client, conversationId]);
  useEffect(() => stop, [stop]);
  return useMemo(() => ({start, stop}), [start, stop]);
}

/**
 * A conversation member's name, from what the page already has: the conversation's listed
 * members (a one-to-one's other person, a group's first five), its cached member list, then the
 * authors of its cached messages. Undefined when none has them.
 */
export function knownName(
  queryClient: QueryClient,
  conversation: Conversation,
  userId: string
): string | undefined {
  const listed = conversation.members.find(member => member.user.id === userId);
  if (listed) return listed.user.displayName;
  const members = queryClient.getQueryData<{items: ConversationMember[]}>(
    chatKeys.members(conversation.id)
  );
  const member = members?.items.find(item => item.user.id === userId);
  if (member) return member.user.displayName;
  const messages = queryClient.getQueryData<MessagesData>(chatKeys.messages(conversation.id));
  for (const page of messages?.pages ?? []) {
    const message = page.items.find(item => item.author.id === userId);
    if (message) return message.author.displayName;
  }
  return undefined;
}

/**
 * The names of the people typing in an open conversation, for its thread's typing line. Someone
 * the page doesn't know yet (in a big group) has the conversation's member list loaded, and shows
 * once it's here.
 */
export function useTypingNames(conversation: Conversation): readonly string[] {
  const queryClient = useQueryClient();
  const typists = useTypists(conversation.id);
  const names = typists.map(id => knownName(queryClient, conversation, id));
  const isMissing = names.some(name => name === undefined);
  const members = useQuery({...conversationMembersQuery(conversation.id), enabled: isMissing});
  const key = names.join('\n');
  return useMemo(
    () =>
      typists
        .map(id => knownName(queryClient, conversation, id))
        .filter((name): name is string => name !== undefined),
    // The names, not the arrays: a refresh with the same people keeps the same list.
    [key, members.data]
  );
}

/**
 * Conversations as the chat list shows them (`conversationItem`), live: a one-to-one's other
 * person marked while active, and who is typing in place of the last message. The one-to-ones'
 * other people (active accounts) are watched while the list shows them. A row names only people
 * the page knows (`knownName`): typing in a big group by someone it doesn't shows in the thread,
 * not in the row, unless three or more are typing ("Several people are typing…").
 */
export function useConversationItems(
  conversations: readonly Conversation[],
  readerId: string
): ConversationItem[] {
  const queryClient = useQueryClient();
  const isActive = usePresence();
  const typistsOf = useTyping();
  const others = conversations.flatMap(conversation => {
    const other = otherPerson(conversation);
    return other?.active ? [other.user.id] : [];
  });
  useWatchPresence(others, WATCH_PRIORITY.list);
  return conversations.map(conversation => {
    const item = conversationItem(conversation, readerId);
    const other = otherPerson(conversation);
    const names = typistsOf(conversation.id).map(id => knownName(queryClient, conversation, id));
    // Three or more need no names ("Several people are typing…"); one or two, all known.
    const isSayable = names.length > 2 || names.every(name => name !== undefined);
    const typing = isSayable ? typingText(names.map(name => name ?? '')) : null;
    return {
      ...item,
      ...(other?.active && isActive(other.user.id) && {isActive: true}),
      ...(typing && {typingText: typing})
    };
  });
}
