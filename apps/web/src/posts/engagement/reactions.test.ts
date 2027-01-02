import type {ReactionSummary, ReactionType} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {
  describeReactions,
  noReactions,
  REACTION_LABELS,
  topReactions,
  withViewerReaction
} from './reactions';

function summary(
  counts: Partial<Record<ReactionType, number>>,
  viewerReaction: ReactionType | null = null
): ReactionSummary {
  const all = {...noReactions().counts, ...counts};
  return {counts: all, total: Object.values(all).reduce((a, b) => a + b, 0), viewerReaction};
}

describe('reactions', () => {
  it('labels every reaction in sentence case', () => {
    expect(Object.values(REACTION_LABELS)).toEqual([
      'Like',
      'Love',
      'Celebrate',
      'Thanks',
      'Insightful',
      'Funny',
      'Sad'
    ]);
  });

  it('starts with all seven counts at zero', () => {
    expect(noReactions()).toEqual({
      counts: {like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0},
      total: 0,
      viewerReaction: null
    });
  });

  it('picks the three most used reactions, ties in display order, never unused ones', () => {
    expect(topReactions(summary({sad: 5, love: 2, funny: 2, like: 2}))).toEqual([
      'sad',
      'like',
      'love'
    ]);
    expect(topReactions(summary({thanks: 1}))).toEqual(['thanks']);
    expect(topReactions(summary({}))).toEqual([]);
  });

  it('applies the viewer’s new reaction to the counts', () => {
    const before = summary({like: 2, love: 1}, 'like');

    expect(withViewerReaction(before, 'love')).toEqual(summary({like: 1, love: 2}, 'love'));
    expect(withViewerReaction(before, null)).toEqual(summary({like: 1, love: 1}, null));
    expect(withViewerReaction(summary({love: 1}), 'like')).toEqual(
      summary({like: 1, love: 1}, 'like')
    );
    expect(withViewerReaction(before, 'like')).toEqual(before);
  });

  it('keeps a post’s faces until the server’s answer replaces them', () => {
    const bea = {id: 'u-bea', displayName: 'Bea', jobTitle: null, department: null, photo: null};
    expect(withViewerReaction({...summary({love: 1}), recent: [bea]}, 'like')).toEqual({
      ...summary({like: 1, love: 1}, 'like'),
      recent: [bea]
    });
  });

  it('never counts below zero, even from a summary that’s out of step', () => {
    expect(withViewerReaction({...noReactions(), viewerReaction: 'sad'}, null)).toEqual(
      noReactions()
    );
  });

  it('describes a summary for screen readers', () => {
    expect(describeReactions(summary({like: 1}))).toBe('1 reaction: Like');
    expect(describeReactions(summary({like: 3, love: 2, celebrate: 1, sad: 1}))).toBe(
      '7 reactions: Like, Love and Celebrate'
    );
  });
});
