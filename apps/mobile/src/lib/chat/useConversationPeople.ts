// A group conversation's people against React and the network, for its People screen: loaded on
// opening and on pull to refresh, and fetched again quietly whenever the conversation changes
// (Bellatrix: `conversation.updated`, which the chat routing passes on at once as an `updated`
// signal), on resync, and when the reader is removed (which answers 404).

import type { ConversationMember } from '@beacon/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isProblem, type ApiClient, type ApiError } from '../api';
import { listConversationMembers } from './chatApi';
import { chatSignals, type ChatSignal, type ChatSignals } from './signals';

export type PeopleState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly members: readonly ConversationMember[] }
  | { readonly status: 'error'; readonly error: ApiError };

export interface ConversationPeople {
  readonly state: PeopleState;
  /** While a pull to refresh is on its way. */
  readonly refreshing: boolean;
  /** Pull to refresh: resolves once the answer is in. */
  readonly refresh: () => Promise<void>;
  /** Loads them again after they failed to load. */
  readonly reload: () => void;
}

/**
 * Whether `signal` means the people in conversation `id` may have changed. The conversation fetched
 * again (`conversation`) isn't one: every change to its people on the server also sends
 * `conversation.updated` (`updated`), which has already fetched them, and a conversation is fetched
 * again for much that leaves its people as they were.
 */
function changesPeople(signal: ChatSignal, id: string): boolean {
  switch (signal.type) {
    case 'updated':
    case 'removed':
      return signal.conversationId === id;
    case 'resync':
      return true;
    default:
      return false;
  }
}

export function useConversationPeople(api: ApiClient, id: string, signals: ChatSignals = chatSignals): ConversationPeople {
  const [state, setState] = useState<PeopleState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  /**
   * Fetches the people, calling off any fetch before it so an older answer can't land last. A quiet
   * fetch that fails keeps the list on screen, unless the reader is no longer in the conversation.
   */
  const load = useCallback(
    async (quiet: boolean) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const result = await listConversationMembers(api, id, controller.signal);
      if (controller.signal.aborted) return;
      inFlight.current = null;
      if (result.ok) setState({ status: 'loaded', members: result.data.items });
      else
        setState((current) =>
          quiet && current.status === 'loaded' && !isProblem(result.error, 'not_found') ? current : { status: 'error', error: result.error },
        );
    },
    [api, id],
  );

  useEffect(() => {
    void load(false);
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [load]);

  useEffect(
    () =>
      signals.subscribe((signal) => {
        if (changesPeople(signal, id)) void load(true);
      }),
    [signals, id, load],
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load(false);
    setRefreshing(false);
  }, [load]);

  return { state, refreshing, refresh, reload: () => void load(false) };
}
