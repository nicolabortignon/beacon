// Adding people to a group chat (Bellatrix) against React and the network, for its Add people
// screen. The conversation and its people are fetched afresh on opening (the list's copy can be
// stale, and whether there's a history to share depends on its last message), and again when it
// changes while the screen is open; a message arriving meanwhile makes the choice appear. The
// people chosen and the choice hold still while the request is on its way. Once added, the toast
// is worded from what was sent and the server's answer, and the conversation is fetched again for
// the thread, the list and People.

import { addedPeopleMessage, conversationTitle, peopleAdded, type AddConversationMembersRequest, type Conversation, type UserSummary } from '@beacon/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { endsSession, isProblem, type ApiClient, type ApiError } from '../api';
import type { ErrorMessage } from '../messages';
import { addRefusal, roomToAdd, sharedHistory, toggleToAdd, type HistoryChoice } from './addPeople';
import { addConversationMembers, getConversation, listConversationMembers } from './chatApi';
import { conversationsStore, type ConversationsStore } from './conversations';
import { chatSignals, type ChatSignals } from './signals';

export interface AddPeopleDependencies {
  readonly store?: ConversationsStore;
  readonly signals?: ChatSignals;
}

/** Refusals that may mean the chat changed under the screen: it fetches the chat again. */
const REFUSALS_ABOUT_THE_CHAT = ['forbidden', 'not_found', 'validation_failed'] as const;

type Loaded = { readonly conversation: Conversation; readonly memberIds: ReadonlySet<string> };

type LoadState =
  | { readonly status: 'loading' }
  | ({ readonly status: 'loaded' } & Loaded)
  | { readonly status: 'error'; readonly error: ApiError };

export interface AddPeople {
  readonly status: LoadState['status'];
  /** Why it couldn't load (`not_found`: the reader isn't in it); null otherwise. */
  readonly error: ApiError | null;
  /** The conversation's name, for the toast; empty until it has loaded. */
  readonly title: string;
  /** How many more people it can take. */
  readonly room: number;
  /** It has loaded and has no room left: nobody can be added. */
  readonly isFull: boolean;
  /** It has loaded and the reader may add people to it (a group's admin); false before it has loaded. */
  readonly canAdd: boolean;
  /** There's a history to share (the reader can see a message), so "Chat history" is asked. */
  readonly canShare: boolean;
  /** Whether someone is in it already (the reader included): they aren't offered. The same function until its people change. */
  readonly isInIt: (userId: string) => boolean;
  readonly chosen: ReadonlyMap<string, UserSummary>;
  readonly toggle: (person: UserSummary) => void;
  readonly history: HistoryChoice;
  readonly setHistory: (choice: HistoryChoice) => void;
  /** While the request is on its way: nothing chosen changes, and Add shows progress. */
  readonly saving: boolean;
  /** Why nobody was added, for the alert at the top; null otherwise. */
  readonly alert: ErrorMessage | null;
  /** Changes with every refusal, so the same one twice is read out again. */
  readonly alertKey: number;
  /** Adds the people chosen. Resolves to the toast's words once added, or null if nobody was. */
  readonly add: () => Promise<string | null>;
  /** Loads it again after it failed to load. */
  readonly reload: () => void;
}

/**
 * Fetches the conversation again and hands it to the list and any open screen (the thread's header,
 * People). Not tied to the Add people screen, which has usually closed by the time it answers.
 */
async function refreshConversation(api: ApiClient, id: string, store: ConversationsStore, signals: ChatSignals): Promise<void> {
  const result = await getConversation(api, id);
  if (!result.ok) return;
  store.dispatch({ type: 'fetched', conversation: result.data });
  signals.emit({ type: 'conversation', conversation: result.data });
}

export function useAddPeople(api: ApiClient, id: string, myId: string, dependencies: AddPeopleDependencies = {}): AddPeople {
  const store = dependencies.store ?? conversationsStore;
  const signals = dependencies.signals ?? chatSignals;

  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [sawMessage, setSawMessage] = useState(false);
  const [chosen, setChosen] = useState<ReadonlyMap<string, UserSummary>>(new Map());
  const [history, setHistoryState] = useState<HistoryChoice>('new');
  const [saving, setSaving] = useState(false);
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
  const [alertKey, setAlertKey] = useState(0);
  const inFlight = useRef<AbortController | null>(null);
  // Read by the actions, which may run before the next render.
  const savingNow = useRef(false);

  /** The conversation and its people, calling off any fetch before; a quiet one that fails keeps what's shown. */
  const fetchBoth = useCallback(
    async (quiet: boolean) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      if (!quiet) setLoad({ status: 'loading' });
      const [conversation, members] = await Promise.all([getConversation(api, id, controller.signal), listConversationMembers(api, id, controller.signal)]);
      if (controller.signal.aborted) return;
      inFlight.current = null;
      const failure = !conversation.ok ? conversation.error : !members.ok ? members.error : null;
      if (failure !== null) {
        setLoad((current) => (quiet && current.status === 'loaded' && !isProblem(failure, 'not_found') ? current : { status: 'error', error: failure }));
        return;
      }
      if (!conversation.ok || !members.ok) return;
      setLoad({ status: 'loaded', conversation: conversation.data, memberIds: new Set([myId, ...members.data.items.map((person) => person.user.id)]) });
    },
    [api, id, myId],
  );

  useEffect(() => {
    void fetchBoth(false);
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [fetchBoth]);

  // While it's open: a message means there's a history to share; a change to the conversation, a
  // resync or the reader's removal fetches it again.
  useEffect(
    () =>
      signals.subscribe((signal) => {
        switch (signal.type) {
          case 'message':
            if (signal.message.conversationId === id) setSawMessage(true);
            break;
          case 'conversation':
            if (signal.conversation.id === id) setLoad((current) => (current.status === 'loaded' ? { ...current, conversation: signal.conversation } : current));
            break;
          case 'updated':
          case 'removed':
            if (signal.conversationId === id) void fetchBoth(true);
            break;
          case 'resync':
            void fetchBoth(true);
            break;
          default:
            break;
        }
      }),
    [signals, id, fetchBoth],
  );

  const loaded = load.status === 'loaded' ? load : null;
  const title = loaded === null ? '' : conversationTitle(loaded.conversation);
  const room = loaded === null ? 0 : roomToAdd(loaded.conversation.memberCount);
  const canShare = loaded !== null && (loaded.conversation.lastMessage !== null || sawMessage);
  const memberIds = loaded?.memberIds;
  const isInIt = useCallback((userId: string) => memberIds?.has(userId) ?? userId === myId, [memberIds, myId]);

  // Someone chosen who is in it now (another admin added them meanwhile) is let go: they're no longer
  // offered, so their tag can't stay. Not while adding, which holds the choices still.
  useEffect(() => {
    if (memberIds === undefined || saving) return;
    setChosen((current) => {
      const next = new Map([...current].filter(([userId]) => !memberIds.has(userId)));
      return next.size === current.size ? current : next;
    });
  }, [memberIds, saving]);

  const toggle = useCallback(
    (person: UserSummary) => {
      if (savingNow.current) return;
      setChosen((current) => toggleToAdd(current, person, room));
    },
    [room],
  );

  const setHistory = useCallback((choice: HistoryChoice) => {
    if (!savingNow.current) setHistoryState(choice);
  }, []);

  const add = async (): Promise<string | null> => {
    if (loaded === null || chosen.size === 0 || savingNow.current) return null;
    // What's sent, kept as sent: the toast says this, whatever the screen shows afterwards.
    const userIds = [...chosen.keys()];
    const shareHistory = sharedHistory(canShare, history);
    const request: AddConversationMembersRequest = shareHistory === undefined ? { userIds } : { userIds, shareHistory };
    const before = loaded.memberIds;
    savingNow.current = true;
    setSaving(true);
    setAlert(null);
    const result = await addConversationMembers(api, id, userIds, shareHistory);
    savingNow.current = false;
    setSaving(false);
    if (!result.ok) {
      // Sign-in is already showing once the session has ended.
      if (result.error.kind === 'aborted' || endsSession(result.error)) return null;
      setAlert(addRefusal(result.error));
      setAlertKey((key) => key + 1);
      // A refusal about the chat itself (the reader is no longer an admin, or no longer in it, or
      // it has filled up): look again, so the screen says so instead of offering what it refuses.
      if (REFUSALS_ABOUT_THE_CHAT.some((code) => isProblem(result.error, code))) void fetchBoth(true);
      return null;
    }
    const everyone = result.data.items;
    setLoad((current) => (current.status === 'loaded' ? { ...current, memberIds: new Set([myId, ...everyone.map((person) => person.user.id)]) } : current));
    setChosen(new Map());
    void refreshConversation(api, id, store, signals);
    // The server skips people already in it, whom this screen may not have known of: its answer
    // says whom this added. Worded by @beacon/core, as the web app's toast is.
    const added = peopleAdded(everyone, request, { adderId: myId, knownIn: [...before] });
    return addedPeopleMessage(title, request, added.length);
  };

  return {
    status: load.status,
    error: load.status === 'error' ? load.error : null,
    title,
    room,
    isFull: loaded !== null && room === 0,
    canAdd: loaded !== null && loaded.conversation.kind === 'group' && loaded.conversation.viewer.canManageMembers,
    canShare,
    isInIt,
    chosen,
    toggle,
    history,
    setHistory,
    saving,
    alert,
    alertKey,
    add,
    reload: () => void fetchBoth(false),
  };
}
