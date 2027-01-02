import type { Post, PostViewer } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { noReactionsFixture, postPlaceholders, postViewer } from '../../test/fixtures';
import { postFooter } from './footer';

const post = (overrides: Partial<Post> = {}, flags: Partial<PostViewer> = {}): Post => ({
  id: 'p-1',
  group: { id: 'g-1', name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
  body: 'Hello',
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  pinned: false,
  ...postPlaceholders(),
  viewer: postViewer(flags),
  ...overrides,
});

const reacted = { ...noReactionsFixture(), counts: { ...noReactionsFixture().counts, like: 2 }, total: 2 };

describe('postFooter', () => {
  it('shows nothing for a post without engagement that the person can’t react to or comment on', () => {
    expect(postFooter(post(), noReactionsFixture(), { onPostScreen: false })).toEqual({
      summary: false,
      comments: null,
      seenBy: null,
      react: false,
      comment: false,
    });
  });

  it('offers React and Comment only as the viewer flags allow', () => {
    expect(postFooter(post({}, { canReact: true }), noReactionsFixture(), { onPostScreen: false })).toMatchObject({ react: true, comment: false });
    expect(postFooter(post({}, { canComment: true }), noReactionsFixture(), { onPostScreen: false })).toMatchObject({ react: false, comment: true });
  });

  it('links the comment count to the post, except on the post’s own screen', () => {
    expect(postFooter(post({ commentCount: 3 }), noReactionsFixture(), { onPostScreen: false })).toMatchObject({ summary: true, comments: 'link' });
    expect(postFooter(post({ commentCount: 3 }), noReactionsFixture(), { onPostScreen: true })).toMatchObject({ comments: 'text' });
  });

  it('opens who has seen the post only for those the server allows, and shows the count to everyone', () => {
    expect(postFooter(post({ seenCount: 5 }, { canSeeSeenBy: true }), noReactionsFixture(), { onPostScreen: false }).seenBy).toBe('link');
    expect(postFooter(post({ seenCount: 5 }), noReactionsFixture(), { onPostScreen: false }).seenBy).toBe('text');
    expect(postFooter(post({ seenCount: 0 }, { canSeeSeenBy: true }), noReactionsFixture(), { onPostScreen: false }).seenBy).toBeNull();
  });

  it('shows the summary line once there are reactions', () => {
    expect(postFooter(post(), reacted, { onPostScreen: false }).summary).toBe(true);
  });
});
