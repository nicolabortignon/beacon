import type { ReactionSummary, ReactionType } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { noReactionsFixture } from '../../test/fixtures';
import { API_TIMEOUT_MS } from '../api';
import {
  CONFIRMED_REACTION_WINDOW_MS,
  initialReactionSync,
  parseReactionCountsParam,
  predatesConfirmation,
  reactionButton,
  reactionCountsParam,
  reactionCountLabel,
  reactionRequest,
  reactionSummaryLabel,
  reactionSyncReducer,
  shownSummary,
  tapReaction,
  topReactions,
  withReaction,
  type ReactionSyncAction,
  type ReactionSyncState,
} from './reactions';

const summary = (counts: Partial<Record<ReactionType, number>> = {}, viewerReaction: ReactionType | null = null, total?: number): ReactionSummary => {
  const all = { ...noReactionsFixture().counts, ...counts };
  return { counts: all, total: total ?? Object.values(all).reduce((sum, value) => sum + value, 0), viewerReaction };
};

const run = (state: ReactionSyncState, ...actions: ReactionSyncAction[]) => actions.reduce(reactionSyncReducer, state);

describe('withReaction', () => {
  it('adds a first reaction', () => {
    expect(withReaction(summary({ love: 2 }), 'like')).toEqual(summary({ like: 1, love: 2 }, 'like'));
  });

  it('replaces the person’s reaction, moving their count from one type to the other', () => {
    expect(withReaction(summary({ like: 3, love: 1 }, 'like'), 'love')).toEqual(summary({ like: 2, love: 2 }, 'love'));
  });

  it('removes the person’s reaction', () => {
    expect(withReaction(summary({ like: 3 }, 'like'), null)).toEqual(summary({ like: 2 }, null));
  });

  it('changes nothing when the reaction is already the person’s', () => {
    const current = summary({ like: 3 }, 'like');
    expect(withReaction(current, 'like')).toBe(current);
  });

  it('keeps a post’s faces until the server’s answer replaces them', () => {
    const bea = { id: 'u-bea', displayName: 'Bea', jobTitle: null, department: null, photo: null };
    expect(withReaction({ ...summary({ love: 1 }), recent: [bea] }, 'like')).toEqual({ ...summary({ like: 1, love: 1 }, 'like'), recent: [bea] });
  });

  it('keeps reactions the app does not know in the total', () => {
    expect(withReaction(summary({ like: 1 }, null, 4), 'sad')).toEqual(summary({ like: 1, sad: 1 }, 'sad', 5));
  });

  it('never counts below zero when the summary is behind', () => {
    expect(withReaction(summary({}, 'like', 0), null)).toEqual(summary({}, null, 0));
  });
});

describe('tapReaction', () => {
  it('reacts with Like when the person has no reaction', () => {
    expect(tapReaction(summary({ love: 4 }))).toBe('like');
  });

  it('removes the person’s reaction, whichever it is', () => {
    expect(tapReaction(summary({ like: 1 }, 'like'))).toBeNull();
    expect(tapReaction(summary({ celebrate: 1 }, 'celebrate'))).toBeNull();
  });
});

describe('summaries', () => {
  it('lists the most used reactions first, ties in display order, leaving out unused ones', () => {
    expect(topReactions(summary({ sad: 5, love: 2, like: 2, thanks: 1 }))).toEqual(['sad', 'like', 'love']);
    expect(topReactions(summary({ funny: 1 }))).toEqual(['funny']);
    expect(topReactions(summary())).toEqual([]);
  });

  it('counts reactions in words', () => {
    expect(reactionCountLabel(0)).toBe('No reactions');
    expect(reactionCountLabel(1)).toBe('1 reaction');
    expect(reactionCountLabel(1200)).toBe('1,200 reactions');
  });

  it('describes a summary for screen readers, with each reaction by its label and the person’s own', () => {
    expect(reactionSummaryLabel(summary({ like: 8, love: 3, thanks: 1 }, 'love'))).toBe('12 reactions: 8 Like, 3 Love, 1 Thanks. You reacted with Love.');
    expect(reactionSummaryLabel(summary({ funny: 1 }))).toBe('1 reaction: 1 Funny.');
  });

  it('labels the reaction button with the person’s reaction, or Like', () => {
    expect(reactionButton(summary())).toEqual({ emoji: '👍', label: 'Like', selected: false, hint: 'Reacts with Like. Actions offer the other reactions.' });
    expect(reactionButton(summary({ love: 1 }, 'love'))).toEqual({ emoji: '❤️', label: 'Love', selected: true, hint: 'Removes your reaction. Actions offer the other reactions.' });
  });
});

describe('reaction sync', () => {
  const start = (current: ReactionSummary) => initialReactionSync(current);

  it('shows a choice at once and sends it', () => {
    const state = run(start(summary({ love: 1 })), { type: 'choose', reaction: 'like' });
    expect(shownSummary(state)).toEqual(summary({ like: 1, love: 1 }, 'like'));
    expect(reactionRequest(state)).toEqual({ reaction: 'like' });
  });

  it('sends nothing when the choice is what the server already has', () => {
    expect(reactionRequest(run(start(summary({ like: 1 }, 'like')), { type: 'choose', reaction: 'like' }))).toBeNull();
  });

  it('takes the server’s answer as the new summary', () => {
    const state = run(start(summary()), { type: 'choose', reaction: 'like' }, { type: 'sending', reaction: 'like' }, { type: 'sent', summary: summary({ like: 5 }, 'like') });
    expect(shownSummary(state)).toEqual(summary({ like: 5 }, 'like'));
    expect(reactionRequest(state)).toBeNull();
  });

  it('sends one request at a time, then the latest choice once the first is answered', () => {
    let state = run(start(summary()), { type: 'choose', reaction: 'like' }, { type: 'sending', reaction: 'like' });
    state = run(state, { type: 'choose', reaction: null }, { type: 'choose', reaction: 'love' });
    // Still waiting for the first answer: the latest choice shows, but nothing else is sent yet.
    expect(shownSummary(state)).toEqual(summary({ love: 1 }, 'love'));
    expect(reactionRequest(state)).toBeNull();
    state = run(state, { type: 'sent', summary: summary({ like: 1 }, 'like') });
    expect(shownSummary(state)).toEqual(summary({ love: 1 }, 'love'));
    expect(reactionRequest(state)).toEqual({ reaction: 'love' });
  });

  it('sends nothing more when the person went back to what the server has', () => {
    let state = run(start(summary()), { type: 'choose', reaction: 'like' }, { type: 'sending', reaction: 'like' }, { type: 'choose', reaction: null });
    state = run(state, { type: 'sent', summary: summary({ like: 1 }, 'like') });
    expect(reactionRequest(state)).toEqual({ reaction: null });
    state = run(state, { type: 'sending', reaction: null }, { type: 'sent', summary: summary({}, null) });
    expect(reactionRequest(state)).toBeNull();
    expect(shownSummary(state)).toEqual(summary());
  });

  it('goes back to the server’s summary when sending fails', () => {
    const before = summary({ love: 2 }, 'love');
    const state = run(start(before), { type: 'choose', reaction: null }, { type: 'sending', reaction: null }, { type: 'failed' });
    expect(shownSummary(state)).toEqual(before);
    expect(reactionRequest(state)).toBeNull();
  });

  it('takes a fresher summary from elsewhere (a reload) only while nothing is being sent', () => {
    const fresher = summary({ like: 9, love: 2 }, 'love');
    expect(shownSummary(run(start(summary()), { type: 'external', summary: fresher }))).toEqual(fresher);

    const busy = run(start(summary()), { type: 'choose', reaction: 'like' }, { type: 'sending', reaction: 'like' }, { type: 'external', summary: fresher });
    expect(shownSummary(busy)).toEqual(summary({ like: 1 }, 'like'));
  });

  it('ignores a duplicate start while a request is in flight', () => {
    const sending = run(start(summary()), { type: 'choose', reaction: 'like' }, { type: 'sending', reaction: 'like' });
    expect(reactionSyncReducer(sending, { type: 'sending', reaction: 'like' })).toBe(sending);
  });
});

describe('counts for the "Who reacted" screen', () => {
  it('passes the types people used, most used first, and reads them back', () => {
    const counts = reactionCountsParam(summary({ love: 3, like: 8, thanks: 1 }));
    expect(counts).toBe('like:8,love:3,thanks:1');
    expect(parseReactionCountsParam(counts)).toEqual([
      { type: 'like', count: 8 },
      { type: 'love', count: 3 },
      { type: 'thanks', count: 1 },
    ]);
  });

  it('ignores anything it can’t read, such as a link typed by hand', () => {
    expect(parseReactionCountsParam('like:2,wow:5,love:x,sad:-1,funny:3')).toEqual([
      { type: 'like', count: 2 },
      { type: 'funny', count: 3 },
    ]);
    expect(parseReactionCountsParam(undefined)).toEqual([]);
    expect(parseReactionCountsParam(['like:1'])).toEqual([]);
  });
});

describe('predatesConfirmation', () => {
  const NOW = Date.parse('2027-01-01T12:00:00Z');
  const confirmed = { summary: summary({ love: 1 }, 'love'), at: NOW };

  it('spots a reload that disagrees with the person’s confirmed reaction within the API’s time limit of it: it was asked for before', () => {
    expect(predatesConfirmation(summary({ like: 1 }, 'like'), confirmed, NOW + 1_000)).toBe(true);
    expect(predatesConfirmation(summary(), confirmed, NOW + API_TIMEOUT_MS - 1)).toBe(true);
  });

  it('trusts reloads once any request made before the reaction would have timed out and its answer reached the screen', () => {
    expect(CONFIRMED_REACTION_WINDOW_MS).toBe(API_TIMEOUT_MS + 2_000);
    expect(predatesConfirmation(summary({ like: 1 }, 'like'), confirmed, NOW + API_TIMEOUT_MS + 1_000)).toBe(true);
    expect(predatesConfirmation(summary({ like: 1 }, 'like'), confirmed, NOW + CONFIRMED_REACTION_WINDOW_MS)).toBe(false);
  });

  it('trusts a reload that agrees with the person’s reaction, whatever others did', () => {
    expect(predatesConfirmation(summary({ love: 5, sad: 2 }, 'love'), confirmed, NOW + 1_000)).toBe(false);
  });

  it('trusts everything when nothing has been confirmed', () => {
    expect(predatesConfirmation(summary({ like: 1 }, 'like'), undefined, NOW)).toBe(false);
  });
});
