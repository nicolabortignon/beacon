// Runs a reaction (reactions.ts) against React and the network, for a post or a comment: a choice
// shows at once, requests go one at a time with the latest choice, and a failure goes back to the
// server's summary and is reported. A reload asked for before the person's reaction was confirmed
// can't undo it, on any screen: the confirmed summary stays, and goes back where the reload went.
// Confirmations belong to the session, so another sign-in, person or server never sees them.

import type { ReactionSummary, ReactionType } from '@beacon/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient, ApiError } from '../api';
import { removeReaction, setReaction, type ReactionTarget } from '../engagementApi';
import { localChangeKeys, localChanges } from '../live/localChanges';
import {
  CONFIRMED_REACTION_WINDOW_MS,
  initialReactionSync,
  predatesConfirmation,
  reactionRequest,
  reactionSyncReducer,
  shownSummary,
  tapReaction,
  type ConfirmedReaction,
  type ReactionSyncAction,
} from './reactions';

/**
 * The person's latest confirmed reactions, by post or comment, shared by every screen showing them.
 * Kept per API client: the session makes a new one for each sign-in, server and signed-out state,
 * so a new session starts with none, and an old session's go with its client.
 */
let confirmations = new WeakMap<ApiClient, Map<string, ConfirmedReaction>>();
const keyOf = (kind: ReactionTarget['kind'], id: string) => `${kind}:${id}`;

/** Forgets confirmed reactions, between tests. */
export function forgetConfirmedReactions(): void {
  confirmations = new WeakMap();
}

function confirm(api: ApiClient, kind: ReactionTarget['kind'], id: string, summary: ReactionSummary): void {
  const now = Date.now();
  let session = confirmations.get(api);
  if (session === undefined) {
    session = new Map();
    confirmations.set(api, session);
  }
  // Older ones can't make a reload stale any more.
  for (const [key, confirmed] of session) if (now - confirmed.at >= CONFIRMED_REACTION_WINDOW_MS) session.delete(key);
  session.set(keyOf(kind, id), { summary, at: now });
}

/** The confirmed summary when `summary` was asked for before it; null when `summary` can be trusted. */
function newerConfirmed(api: ApiClient, kind: ReactionTarget['kind'], id: string, summary: ReactionSummary): ReactionSummary | null {
  const confirmed = confirmations.get(api)?.get(keyOf(kind, id));
  return confirmed !== undefined && predatesConfirmation(summary, confirmed, Date.now()) ? confirmed.summary : null;
}

export interface UseReactionOptions {
  readonly api: ApiClient;
  readonly target: ReactionTarget;
  /** The summary the post or comment came with; a new one (a reload) is taken while nothing is being sent. */
  readonly summary: ReactionSummary;
  /** The server has the person's latest choice: pass the summary on to the rest of the app. */
  readonly onConfirmed?: (summary: ReactionSummary) => void;
  /** Sending failed; the summary is back to the server's. */
  readonly onFailed?: (error: ApiError) => void;
}

export interface ReactionControls {
  readonly shown: ReactionSummary;
  /** Sets the person's reaction, or removes it with null. */
  readonly choose: (reaction: ReactionType | null) => void;
  /** The reaction button's tap: Like, or no reaction when the person has one. */
  readonly tap: () => void;
}

export function useReaction({ api, target, summary, onConfirmed, onFailed }: UseReactionOptions): ReactionControls {
  const { kind, id } = target;
  // Shown again with a copy from before the person's reaction (a card scrolled back into view after
  // a reload): start from the confirmed summary, and put it back where the copy came from.
  const [stale] = useState(() => newerConfirmed(api, kind, id, summary));
  const [state, setState] = useState(() => initialReactionSync(stale ?? summary));
  // The state as of the last action, ahead of the next render, for answers that arrive in between.
  const latest = useRef(state);
  const dispatch = useCallback((action: ReactionSyncAction) => {
    const next = reactionSyncReducer(latest.current, action);
    if (next === latest.current) return;
    latest.current = next;
    setState(next);
  }, []);

  const callbacks = useRef({ onConfirmed, onFailed });
  useEffect(() => {
    callbacks.current = { onConfirmed, onFailed };
  });
  useEffect(() => {
    if (stale !== null) callbacks.current.onConfirmed?.(stale);
  }, [stale]);

  const send = useCallback(async () => {
    const request = reactionRequest(latest.current);
    if (request === null) return;
    dispatch({ type: 'sending', reaction: request.reaction });
    // The counts are this change's until it's answered: live events for them wait (see live/routing.ts).
    const settled = localChanges.begin(localChangeKeys.reaction(kind, id));
    try {
      const to: ReactionTarget = { kind, id };
      const result = request.reaction === null ? await removeReaction(api, to) : await setReaction(api, to, request.reaction);
      if (!result.ok) {
        dispatch({ type: 'failed' });
        if (result.error.kind !== 'aborted') callbacks.current.onFailed?.(result.error);
        return;
      }
      dispatch({ type: 'sent', summary: result.data });
      confirm(api, kind, id, result.data);
      // The person changed their mind meanwhile: send that, and pass on only the final answer.
      if (reactionRequest(latest.current) !== null) send();
      else callbacks.current.onConfirmed?.(result.data);
    } finally {
      settled();
    }
  }, [api, dispatch, kind, id]);

  // A summary from elsewhere: the post was loaded again, or changed on another screen.
  const lastSummary = useRef(summary);
  useEffect(() => {
    if (summary === lastSummary.current) return;
    lastSummary.current = summary;
    const confirmed = newerConfirmed(api, kind, id, summary);
    if (confirmed === null) dispatch({ type: 'external', summary });
    // Asked for before the person's reaction: keep theirs, and put it back where the reload went.
    else callbacks.current.onConfirmed?.(confirmed);
  }, [summary, dispatch, api, kind, id]);

  const choose = useCallback(
    (reaction: ReactionType | null) => {
      dispatch({ type: 'choose', reaction });
      send();
    },
    [dispatch, send],
  );
  const tap = useCallback(() => choose(tapReaction(shownSummary(latest.current))), [choose]);

  return { shown: shownSummary(state), choose, tap };
}
