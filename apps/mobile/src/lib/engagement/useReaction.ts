// Runs a reaction (reactions.ts) against React and the network, for a post or a comment: a choice
// shows at once, requests go one at a time with the latest choice, and a failure goes back to the
// server's summary and is reported.

import type { ReactionSummary, ReactionType } from '@beacon/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient, ApiError } from '../api';
import { removeReaction, setReaction, type ReactionTarget } from '../engagementApi';
import { initialReactionSync, reactionRequest, reactionSyncReducer, shownSummary, tapReaction, type ReactionSyncAction } from './reactions';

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
  const [state, setState] = useState(() => initialReactionSync(summary));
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

  const { kind, id } = target;
  const send = useCallback(async () => {
    const request = reactionRequest(latest.current);
    if (request === null) return;
    dispatch({ type: 'sending', reaction: request.reaction });
    const to: ReactionTarget = { kind, id };
    const result = request.reaction === null ? await removeReaction(api, to) : await setReaction(api, to, request.reaction);
    if (!result.ok) {
      dispatch({ type: 'failed' });
      if (result.error.kind !== 'aborted') callbacks.current.onFailed?.(result.error);
      return;
    }
    dispatch({ type: 'sent', summary: result.data });
    // The person changed their mind meanwhile: send that, and pass on only the final answer.
    if (reactionRequest(latest.current) !== null) send();
    else callbacks.current.onConfirmed?.(result.data);
  }, [api, dispatch, kind, id]);

  // A summary from elsewhere: the post was loaded again, or changed on another screen.
  const lastSummary = useRef(summary);
  useEffect(() => {
    if (summary === lastSummary.current) return;
    lastSummary.current = summary;
    dispatch({ type: 'external', summary });
  }, [summary, dispatch]);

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
