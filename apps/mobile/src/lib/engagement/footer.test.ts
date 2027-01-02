import type { Post, PostViewer, UserSummary } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { noReactionsFixture, postPlaceholders, postViewer } from '../../test/fixtures';
import { FACE_SIZE, faceAvatars, postFooter } from './footer';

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

const person = (n: number): UserSummary => ({ id: `u-${n}`, displayName: `Person ${n}`, jobTitle: null, department: null, photo: null });

const reacted = { ...noReactionsFixture(), counts: { ...noReactionsFixture().counts, like: 2 }, total: 2 };

describe('postFooter', () => {
  it('shows nothing for a post without engagement that the person can’t react to or comment on', () => {
    expect(postFooter(post(), noReactionsFixture(), { onPostScreen: false })).toEqual({
      summary: false,
      comments: null,
      seenBy: null,
      react: false,
      comment: false,
      reactionFaces: [],
      seenFaces: [],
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

  it('shows the last reactors beside the reactions shown, and none once there are none', () => {
    const faces = [person(1), person(2), person(3)];
    expect(postFooter(post(), { ...reacted, recent: faces }, { onPostScreen: false }).reactionFaces).toEqual(faces);
    // The reader took back the only reaction: it's gone at once, before the server's answer.
    expect(postFooter(post(), { ...noReactionsFixture(), recent: [person(1)] }, { onPostScreen: false }).reactionFaces).toEqual([]);
  });

  it('shows who has seen the post beside "Seen by" only where it opens the list', () => {
    const seen = [person(4), person(5)];
    expect(postFooter(post({ seenCount: 5, recentlySeenBy: seen }, { canSeeSeenBy: true }), noReactionsFixture(), { onPostScreen: false }).seenFaces).toEqual(seen);
    // As text, "Seen by" has no faces, whatever the post holds.
    expect(postFooter(post({ seenCount: 5, recentlySeenBy: seen }), noReactionsFixture(), { onPostScreen: false })).toMatchObject({ seenBy: 'text', seenFaces: [] });
    expect(postFooter(post({ seenCount: 0, recentlySeenBy: seen }, { canSeeSeenBy: true }), noReactionsFixture(), { onPostScreen: false }).seenFaces).toEqual([]);
  });

  it('shows no more than three of each', () => {
    const many = [1, 2, 3, 4].map(person);
    const parts = postFooter(post({ seenCount: 9, recentlySeenBy: many }, { canSeeSeenBy: true }), { ...reacted, recent: many }, { onPostScreen: false });
    expect(parts.reactionFaces).toEqual(many.slice(0, 3));
    expect(parts.seenFaces).toEqual(many.slice(0, 3));
  });

  it('shows no faces for a post kept from before them', () => {
    const { recentlySeenBy: _seen, ...old } = post({ seenCount: 5 }, { canSeeSeenBy: true });
    expect(postFooter(old, reacted, { onPostScreen: false })).toMatchObject({ seenBy: 'link', reactionFaces: [], seenFaces: [] });
  });
});

describe('faceAvatars', () => {
  it('draws each person at the faces’ size, with the photo source’s variant', () => {
    const photo = { thumb: '/api/v1/media/m-1/thumb', large: '/api/v1/media/m-1/large' };
    const request = { uri: 'https://beacon.example.com/api/v1/media/m-1/thumb', headers: {} };
    const photoSource = vi.fn((given: UserSummary['photo'] | undefined) => (given ? request : null));
    expect(faceAvatars([{ ...person(1), photo }, person(2)], photoSource)).toEqual([
      { id: 'u-1', name: 'Person 1', photo: request },
      { id: 'u-2', name: 'Person 2', photo: null },
    ]);
    expect(photoSource).toHaveBeenCalledWith(photo, FACE_SIZE);
    expect(FACE_SIZE).toBe(20);
  });

  it('draws initials without a photo source', () => {
    expect(faceAvatars([person(1)])).toEqual([{ id: 'u-1', name: 'Person 1', photo: null }]);
  });
});

