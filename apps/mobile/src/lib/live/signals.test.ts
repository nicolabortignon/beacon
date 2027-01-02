import type { Post } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { postPlaceholders, postViewer } from '../../test/fixtures';
import { createLiveSignals, createPostHolders, withLiveCounts } from './signals';

const post = (overrides: Partial<Post> = {}): Post => ({
  id: 'p-1',
  group: { id: 'g-1', name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
  body: 'Hello',
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  pinned: false,
  ...postPlaceholders(),
  viewer: postViewer(),
  ...overrides,
});

const counts = { like: 2, love: 1, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 };

describe('withLiveCounts', () => {
  it('sets the counts an event carries and keeps the rest of the post', () => {
    const before = post({ reactions: { counts: { ...counts, like: 0, love: 0 }, total: 0, viewerReaction: 'like', recent: [] } });
    const after = withLiveCounts(before, { commentCount: 4, seenCount: 9, reactions: { counts, total: 3 } });
    expect(after.commentCount).toBe(4);
    expect(after.seenCount).toBe(9);
    // The reader's own reaction is theirs: events don't carry it. The faces stay.
    expect(after.reactions).toEqual({ counts, total: 3, viewerReaction: 'like', recent: [] });
    expect(after.body).toBe('Hello');
  });

  it('sets each option’s votes, the voters and whether it closed, keeping the reader’s votes', () => {
    const before = post({
      poll: {
        options: [
          { id: 'o-1', text: 'Yes', voteCount: 1 },
          { id: 'o-2', text: 'No', voteCount: 0 },
        ],
        multipleChoice: false,
        closesAt: null,
        closedAt: null,
        voterCount: 1,
        viewerVotes: ['o-1'],
        viewer: { canVote: true, canClose: false },
      },
    });
    const after = withLiveCounts(before, {
      poll: { options: [{ id: 'o-1', voteCount: 3 }, { id: 'o-2', voteCount: 2 }], voterCount: 5, closedAt: '2027-01-01T10:00:00Z' },
    });
    expect(after.poll?.options.map((option) => option.voteCount)).toEqual([3, 2]);
    expect(after.poll?.voterCount).toBe(5);
    expect(after.poll?.closedAt).toBe('2027-01-01T10:00:00Z');
    expect(after.poll?.viewerVotes).toEqual(['o-1']);
  });

  it('returns the same post when nothing changes, so nothing renders again', () => {
    const before = post({ commentCount: 2, seenCount: 3 });
    expect(withLiveCounts(before, { commentCount: 2, seenCount: 3 })).toBe(before);
    // A poll's counts for a post without a poll change nothing.
    expect(withLiveCounts(before, { poll: { options: [], voterCount: 0, closedAt: null } })).toBe(before);
  });
});

describe('live signals', () => {
  it('reaches every listener, even when one stops listening meanwhile', () => {
    const signals = createLiveSignals();
    const seen: string[] = [];
    const stopFirst = signals.subscribe(() => {
      seen.push('first');
      stopFirst();
    });
    signals.subscribe((signal) => seen.push(signal.type));
    signals.emit({ type: 'resync' });
    signals.emit({ type: 'resync' });
    expect(seen).toEqual(['first', 'resync', 'resync']);
  });
});

describe('post holders', () => {
  it('knows whether a screen holds a post, until it lets go', () => {
    const holders = createPostHolders();
    const holds = vi.fn((postId: string) => postId === 'p-1');
    const release = holders.hold(holds);
    expect(holders.isHeld('p-1')).toBe(true);
    expect(holders.isHeld('p-2')).toBe(false);
    release();
    expect(holders.isHeld('p-1')).toBe(false);
  });
});
