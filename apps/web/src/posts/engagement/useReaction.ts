import type {ReactionSummary, ReactionType} from '@beacon/core';
import {type QueryClient, useQueryClient} from '@tanstack/react-query';
import {useCallback, useEffect, useRef} from 'react';
import {engagementApi, type ReactionTarget} from '../../lib/engagementApi';
import {errorMessage} from '../../lib/errors';
import {toast} from '../../lib/toast';
import {announce} from '../../ui/announce';
import {REACTION_LABELS, withViewerReaction} from './reactions';
import {sendAsMutation} from '../../lib/sendAsMutation';

/**
 * The requests for one post's or comment's reaction, one after another, so the server sees the
 * reader's changes in the order they made them.
 */
interface Chain {
  tail: Promise<void>;
  /** The number of the last change made; only its answer is shown. */
  latest: number;
  /** What the server last confirmed (or what was shown before the first change). */
  confirmed: ReactionSummary;
}

/** Per query client, so each test (and each signed-in session) starts afresh. */
const chains = new WeakMap<QueryClient, Map<string, Chain>>();

function chainsOf(queryClient: QueryClient): Map<string, Chain> {
  let map = chains.get(queryClient);
  if (!map) {
    map = new Map();
    chains.set(queryClient, map);
  }
  return map;
}

/**
 * Whether a change the reader made to this reaction is still on its way. Its answer brings the
 * counts as the server has them then, so realtime counts meanwhile can wait for it.
 */
export function isReactionPending(queryClient: QueryClient, {kind, id}: ReactionTarget): boolean {
  return chains.get(queryClient)?.has(`${kind}:${id}`) ?? false;
}

function refusal(error: unknown): string {
  return errorMessage(error, {
    group_archived: 'The group has been archived, so nobody can react in it.',
    forbidden: 'Only members of the group can react.',
    not_found: 'It may have been deleted.'
  });
}

/**
 * Reacting to a post or comment: `react(type)` shows the change at once (through `write`, which
 * stores a summary where the page reads it), then sends it. Quick changes go one after another;
 * the last one's answer is what stays. If that fails, the reaction goes back to what the server
 * last confirmed, and a toast says why.
 */
export function useReaction(
  target: ReactionTarget,
  summary: ReactionSummary,
  write: (summary: ReactionSummary) => void
): (next: ReactionType | null) => void {
  const queryClient = useQueryClient();
  const latest = useRef({summary, write});
  useEffect(() => {
    latest.current = {summary, write};
  });
  const {kind, id} = target;
  return useCallback(
    (next: ReactionType | null) => {
      const current = latest.current.summary;
      if (current.viewerReaction === next) return;
      const map = chainsOf(queryClient);
      const key = `${kind}:${id}`;
      let chain = map.get(key);
      if (!chain) {
        chain = {tail: Promise.resolve(), latest: 0, confirmed: current};
        map.set(key, chain);
      }
      const entry = chain;
      const attempt = ++entry.latest;
      const optimistic = withViewerReaction(current, next);
      // A second change before the page shows this one builds on it.
      latest.current.summary = optimistic;
      latest.current.write(optimistic);
      const send = () =>
        sendAsMutation(queryClient, () =>
          next === null
            ? engagementApi.clearReaction({kind, id})
            : engagementApi.setReaction({kind, id}, next)
        );
      entry.tail = entry.tail.then(send).then(
        answer => {
          entry.confirmed = answer;
          if (entry.latest !== attempt) return;
          map.delete(key);
          latest.current.write(answer);
          announce(next === null ? 'Reaction removed.' : `Reacted with ${REACTION_LABELS[next]}.`);
        },
        (error: unknown) => {
          if (entry.latest !== attempt) return;
          map.delete(key);
          // The reaction the server last confirmed, on the counts shown now: they may be newer.
          const {summary: shownNow, write: store} = latest.current;
          store(withViewerReaction(shownNow, entry.confirmed.viewerReaction));
          toast('negative', `Your reaction wasn’t saved. ${refusal(error)}`);
        }
      );
    },
    [queryClient, kind, id]
  );
}
