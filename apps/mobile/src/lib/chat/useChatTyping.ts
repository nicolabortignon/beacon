// Typing in an open conversation (Betelgeuse), against React: the composer's signals on the realtime
// stream (typing.ts's sender), stopped when the screen loses focus or closes, the app goes to the
// background, or the stream drops; who is typing there (the store the chat routing feeds); and their
// names for the thread's typing line, looked up among the group's people when they aren't known.

import type { Conversation } from '@beacon/core';
import type { ChatMessage } from '@beacon/ui-native';
import { useFocusEffect } from 'expo-router';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { ApiClient } from '../api';
import { LiveContext } from '../live/context';
import { userActivity } from '../live/presenceActivity';
import { listConversationMembers } from './chatApi';
import { createTypingSender, typingNames, typingStore, type TypingStore } from './typing';

export interface TypingSignalHandlers {
  /** The composer's `onTyping`: the reader is writing (at most every 3 seconds). */
  readonly onTyping: () => void;
  /** The composer's `onTypingStop`: they emptied the field, sent, or the composer went. */
  readonly onTypingStop: () => void;
}

/**
 * The composer's typing handlers for conversation `id`, on the app's live stream. `enabled` says
 * whether the reader can type there so that others see it: they may send, and it has a message (the
 * server shows nobody typing in an empty conversation, which would tell the other person it was
 * opened). Nothing goes while the stream isn't live. Typing counts as input for presence.
 */
export function useTypingSignals(id: string, enabled: boolean): TypingSignalHandlers {
  const { client } = useContext(LiveContext);
  const sender = useMemo(() => (client === null ? null : createTypingSender((message) => client.send(message))), [client]);

  useEffect(() => {
    if (client === null || sender === null) return;
    const stopStatus = client.onStatus((status) => {
      if (status !== 'open') sender.reset();
    });
    const background = AppState.addEventListener('change', (next) => {
      if (next === 'background') sender.stopAll();
    });
    return () => {
      stopStatus();
      background.remove();
      sender.stopAll();
    };
  }, [client, sender]);

  // Another screen over it (People, a profile) is leaving it too.
  useFocusEffect(useCallback(() => () => sender?.stopAll(), [sender]));

  // Turned off (the reader removed, say): whatever they were typing stops.
  useEffect(() => {
    if (!enabled) sender?.stopAll();
  }, [enabled, sender]);

  const onTyping = useCallback(() => {
    userActivity.note();
    if (enabled) sender?.start(id);
  }, [enabled, sender, id]);
  const onTypingStop = useCallback(() => sender?.stop(id), [sender, id]);
  return useMemo(() => ({ onTyping, onTypingStop }), [onTyping, onTypingStop]);
}

/** Who is typing in conversation `id`, first to start first (never the reader). */
export function useTypists(id: string, store: TypingStore = typingStore): readonly string[] {
  const read = useCallback(() => store.typists(id), [store, id]);
  return useSyncExternalStore(store.subscribe, read, read);
}

/**
 * The names the typing line shows (`typingNames`): from the conversation's listed people and the
 * loaded messages' authors, and otherwise from its full list of people, fetched once when someone it
 * doesn't know types (a large group lists only five).
 */
export function useTypingNames(api: ApiClient, conversation: Conversation | null, messages: readonly ChatMessage[], typists: readonly string[]): readonly string[] {
  const [fetched, setFetched] = useState<ReadonlyMap<string, string>>(() => new Map());
  const known = useMemo(() => {
    const names = new Map(fetched);
    for (const message of messages) names.set(message.authorId, message.authorName);
    for (const { user } of conversation?.members ?? []) names.set(user.id, user.displayName);
    return names;
  }, [fetched, messages, conversation]);

  const conversationId = conversation?.id ?? null;
  const unknown = typists.filter((userId) => !known.has(userId)).join(',');
  const asked = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  useEffect(() => {
    if (conversationId === null || unknown === '') return;
    const missing = unknown.split(',').filter((userId) => !asked.current.has(userId));
    if (missing.length === 0) return;
    for (const userId of missing) asked.current.add(userId);
    void listConversationMembers(api, conversationId).then((result) => {
      if (!alive.current || !result.ok) return;
      setFetched(new Map(result.data.items.map(({ user }) => [user.id, user.displayName])));
    });
  }, [api, conversationId, unknown]);

  return useMemo(() => typingNames(typists, (userId) => known.get(userId)), [typists, known]);
}
