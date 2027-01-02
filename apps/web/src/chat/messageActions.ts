// What the reader does to a chat message (Bellatrix): editing and deleting their own, and reacting
// to any. Each change shows in the caches the thread reads; a refused one is put back and a toast
// says why, in the server's words. Loaded with the conversation page, which has the Markdown
// parser already.

import type {ReactionSummary, ReactionType} from '@beacon/core';
import {type QueryClient, notifyManager} from '@tanstack/react-query';
import {chatApi, chatKeys} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {sendAsMutation} from '../lib/sendAsMutation';
import {toast} from '../lib/toast';
import {writeOverFetches} from '../posts/engagement/cacheWrites';
import {trackLocalChange} from '../posts/engagement/localChanges';
import {REACTION_LABELS, withViewerReaction} from '../posts/engagement/reactions';
import {announce} from '../ui/announce';
import {excerptOf} from './body';
import {
  applyEdit,
  applyRemoval,
  cachedMessage,
  messageReactionKey,
  patchMessage,
  removalSnapshot,
  undoRemoval
} from './chatCache';

/**
 * Why the server refused something done to a message, for the reader: its own reason when it
 * gives one (not the author, deleted, past the 24 hours, a deactivated person), or what was wrong
 * with the text.
 */
export function actionRefusal(error: unknown): string {
  const problem = problemOf(error);
  const reason = problem?.problem?.detail;
  if (problem?.code === 'forbidden' && reason) return reason;
  const field = problem?.fieldErrors.body ?? problem?.fieldErrors.type;
  if (problem?.code === 'validation_failed' && field) return field;
  return errorMessage(error, {
    forbidden: 'You can’t do that in this conversation.',
    not_found: 'This message isn’t available any more.'
  });
}

/** The queries a change to a conversation's messages writes to. */
function filtersFor(conversationId: string) {
  return [
    {queryKey: chatKeys.messages(conversationId), exact: true},
    {queryKey: chatKeys.list(), exact: true},
    {queryKey: chatKeys.conversation(conversationId), exact: true}
  ];
}

/**
 * Saves a new body for one of the reader's messages. Once the server has it, its message takes
 * the cached one's place, and quotes of it and the list's preview show the new text, unless it was
 * deleted meanwhile, when its tombstone stays. Refused, the message stays as it was and a toast
 * says why. Resolves to whether it was saved.
 */
export async function editMessage(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
  body: string
): Promise<boolean> {
  let message;
  try {
    message = await sendAsMutation(queryClient, () => chatApi.edit(conversationId, messageId, body));
  } catch (error) {
    toast('negative', `Your edit wasn’t saved. ${actionRefusal(error)}`);
    return false;
  }
  const edit = {
    messageId,
    body: message.body,
    excerpt: excerptOf(message),
    editedAt: message.editedAt ?? new Date().toISOString()
  };
  await writeOverFetches(queryClient, filtersFor(conversationId), () =>
    notifyManager.batch(() => {
      // Deleted meanwhile (from another device, say): the tombstone stays. The server's answer
      // is from before the deletion, and would bring the message back.
      patchMessage(queryClient, conversationId, messageId, cached =>
        cached.deletedAt === null ? message : cached
      );
      applyEdit(queryClient, conversationId, edit);
    })
  );
  announce('Message edited');
  return true;
}

/**
 * Deletes one of the reader's messages for everyone: its tombstone shows at once, with quotes of
 * it and the list's preview saying it was deleted. Refused, it all comes back and a toast says
 * why.
 */
export async function deleteMessage(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string
): Promise<void> {
  const snapshot = removalSnapshot(queryClient, conversationId, messageId);
  applyRemoval(queryClient, conversationId, messageId, {
    deletedAt: new Date().toISOString(),
    removedByModerator: false
  });
  announce('Message deleted');
  try {
    await sendAsMutation(queryClient, () => chatApi.remove(conversationId, messageId));
  } catch (error) {
    if (snapshot) undoRemoval(queryClient, conversationId, snapshot);
    toast('negative', `The message wasn’t deleted. ${actionRefusal(error)}`);
  }
}

/**
 * The requests for one message's reaction, one after another, so the server sees the reader's
 * changes in the order they made them (as posts' useReaction).
 */
interface Chain {
  tail: Promise<void>;
  /** The number of the last change made; only its answer is shown. */
  latest: number;
  /** The reaction the server last confirmed (or what was shown before the first change). */
  confirmed: ReactionType | null;
}

/** Per query client, so each test (and each signed-in session) starts afresh. */
const chains = new WeakMap<QueryClient, Map<string, Chain>>();

/**
 * Sets the reader's reaction to a message (null takes it back): it shows at once, then goes to
 * the server. Quick changes go one after another, and the last one's answer is what stays. If that
 * fails, the reaction goes back to what the server last confirmed, on the counts shown now, and a
 * toast says why. Live counts wait while it's on its way (liveChat.ts).
 */
export function reactToMessage(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
  next: ReactionType | null
): void {
  const message = cachedMessage(queryClient, conversationId, messageId);
  if (!message || message.deletedAt !== null) return;
  if (message.reactions.viewerReaction === next) return;
  let byMessage = chains.get(queryClient);
  if (!byMessage) {
    byMessage = new Map();
    chains.set(queryClient, byMessage);
  }
  const map = byMessage;
  let chain = map.get(messageId);
  if (!chain) {
    chain = {tail: Promise.resolve(), latest: 0, confirmed: message.reactions.viewerReaction};
    map.set(messageId, chain);
  }
  const entry = chain;
  const attempt = ++entry.latest;
  const write = (change: (summary: ReactionSummary) => ReactionSummary) =>
    patchMessage(queryClient, conversationId, messageId, cached =>
      cached.deletedAt === null ? {...cached, reactions: change(cached.reactions)} : cached
    );
  write(summary => withViewerReaction(summary, next));
  const send = () =>
    sendAsMutation(queryClient, () =>
      next === null
        ? chatApi.clearReaction(conversationId, messageId)
        : chatApi.setReaction(conversationId, messageId, next)
    );
  entry.tail = entry.tail.then(send).then(
    answer => {
      entry.confirmed = answer.viewerReaction;
      if (entry.latest !== attempt) return;
      map.delete(messageId);
      write(() => answer);
      announce(next === null ? 'Reaction removed.' : `Reacted with ${REACTION_LABELS[next]}.`);
    },
    (error: unknown) => {
      if (entry.latest !== attempt) return;
      map.delete(messageId);
      write(summary => withViewerReaction(summary, entry.confirmed));
      toast('negative', `Your reaction wasn’t saved. ${actionRefusal(error)}`);
    }
  );
  trackLocalChange(queryClient, messageReactionKey(messageId), entry.tail);
}

/** The most older pages a quote loads to find the message it quotes (250 messages). */
export const FIND_MESSAGE_PAGES = 5;

/**
 * Loads older pages of the conversation, up to five, until `messageId` is among the cached
 * messages, for a quote to go to it. Says whether it's there; when it isn't, a toast says why:
 * too far back, or a page that failed to load (`loadOlder` rejects). Once `signal` is aborted
 * (the reader has gone to another conversation), it stops after the page on its way, saying
 * nothing.
 */
export async function findMessage(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
  {
    loadOlder,
    hasOlder,
    signal
  }: {loadOlder: () => Promise<unknown>; hasOlder: () => boolean; signal?: AbortSignal}
): Promise<boolean> {
  const isThere = () => cachedMessage(queryClient, conversationId, messageId) !== undefined;
  try {
    for (let page = 0; page < FIND_MESSAGE_PAGES && !isThere() && hasOlder(); page++) {
      if (signal?.aborted) return false;
      await loadOlder();
    }
  } catch (error) {
    if (!signal?.aborted) {
      toast('negative', `The quoted message couldn’t be loaded. ${errorMessage(error)}`);
    }
    return false;
  }
  if (signal?.aborted) return false;
  if (isThere()) return true;
  toast('neutral', 'That message is too far back to show here.');
  return false;
}
