import type { Poll, ReactionSummary } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { noReactions, parsePoll, parseReactionSummary, parseReactionType } from './engagementApi';
import { noReactionsFixture } from '../test/fixtures';

const reactions: ReactionSummary = {
  counts: { like: 3, love: 1, celebrate: 0, thanks: 2, insightful: 0, funny: 0, sad: 0 },
  total: 6,
  viewerReaction: 'thanks',
};

const poll: Poll = {
  options: [
    { id: 'o-1', text: 'Tuesday', voteCount: 4 },
    { id: 'o-2', text: 'Thursday', voteCount: 2 },
  ],
  multipleChoice: true,
  closesAt: '2027-01-08T12:00:00Z',
  closedAt: null,
  voterCount: 5,
  viewerVotes: ['o-1', 'o-2'],
  viewer: { canVote: true, canClose: true },
};

describe('reactions', () => {
  it('reads a summary exactly as the contract describes it', () => {
    expect(parseReactionSummary(reactions)).toEqual(reactions);
    expect(parseReactionSummary(noReactionsFixture())).toEqual(noReactionsFixture());
    expect(noReactions()).toEqual(noReactionsFixture());
  });

  it('knows the seven reactions and nothing else', () => {
    for (const type of ['like', 'love', 'celebrate', 'thanks', 'insightful', 'funny', 'sad']) {
      expect(parseReactionType(type)).toBe(type);
    }
    expect(parseReactionType('wow')).toBeUndefined();
    expect(parseReactionType(1)).toBeUndefined();
  });

  it("reads the person's reaction from a newer server as none of theirs", () => {
    expect(parseReactionSummary({ ...reactions, viewerReaction: 'wow' })?.viewerReaction).toBeNull();
  });

  it('rejects summaries with a missing, negative or fractional count, or a reaction that is not text', () => {
    const { sad: _sad, ...sixCounts } = reactions.counts;
    for (const malformed of [
      null,
      [],
      { ...reactions, counts: null },
      { ...reactions, counts: sixCounts },
      { ...reactions, counts: { ...reactions.counts, like: -1 } },
      { ...reactions, counts: { ...reactions.counts, love: 1.5 } },
      { ...reactions, counts: { ...reactions.counts, thanks: '2' } },
      { ...reactions, total: undefined },
      { ...reactions, viewerReaction: 7 },
      { counts: reactions.counts, total: 6 },
    ]) {
      expect(parseReactionSummary(malformed), JSON.stringify(malformed)).toBeUndefined();
    }
  });
});

describe('polls', () => {
  it('reads a poll exactly as the contract describes it', () => {
    expect(parsePoll(poll)).toEqual(poll);
    const closed: Poll = { ...poll, multipleChoice: false, closesAt: null, closedAt: '2027-01-01T10:00:00Z', viewerVotes: [], viewer: { canVote: false, canClose: false } };
    expect(parsePoll(closed)).toEqual(closed);
  });

  it('offers nothing the server did not allow: missing or non-true flags are false', () => {
    expect(parsePoll({ ...poll, multipleChoice: 'yes', viewer: { canVote: 1, canClose: true } })).toMatchObject({
      multipleChoice: false,
      viewer: { canVote: false, canClose: true },
    });
    expect(parsePoll({ ...poll, viewer: undefined })?.viewer).toEqual({ canVote: false, canClose: false });
  });

  it('rejects polls with malformed options, votes for other options, or unreadable times and counts', () => {
    for (const malformed of [
      null,
      'Tuesday or Thursday',
      { ...poll, options: null },
      { ...poll, options: [...poll.options, { id: 'o-3', text: 'Friday' }] },
      { ...poll, options: [{ id: 5, text: 'Tuesday', voteCount: 0 }] },
      { ...poll, viewerVotes: ['o-9'] },
      { ...poll, viewerVotes: 'o-1' },
      { ...poll, closesAt: 1767268800 },
      { ...poll, closedAt: false },
      { ...poll, voterCount: -2 },
    ]) {
      expect(parsePoll(malformed), JSON.stringify(malformed)).toBeUndefined();
    }
  });
});
