import { describe, expect, it } from 'vitest';
import type { UserSummary } from './accounts';
import {
  commentTombstone,
  postFaces,
  REACTION_TYPES,
  RECENT_PEOPLE,
  type Comment,
  type PostFacesSource,
} from './engagement';
import type { Post } from './groups';

const comment: Comment = {
  id: 'c-1',
  postId: 'p-1',
  parentId: null,
  author: { id: 'u-1', displayName: 'Ana Silva', jobTitle: null, department: null, photo: null },
  body: 'Something rude',
  createdAt: '2027-01-02T09:00:00Z',
  editedAt: '2027-01-02T09:05:00Z',
  replyCount: 2,
  reactions: {
    counts: { like: 3, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 1, sad: 0 },
    total: 4,
    viewerReaction: 'like',
  },
  viewer: { canEdit: true, canDelete: true, canReply: true, canReact: true },
  removedByModerator: false,
};

describe('commentTombstone', () => {
  it('keeps only who wrote it, when, where and its replies, as the server lists a removed comment', () => {
    const tombstone = commentTombstone(comment);

    expect(tombstone).toEqual({
      id: 'c-1',
      postId: 'p-1',
      parentId: null,
      author: comment.author,
      body: '',
      createdAt: comment.createdAt,
      editedAt: null,
      replyCount: 2,
      reactions: {
        counts: Object.fromEntries(REACTION_TYPES.map((type) => [type, 0])),
        total: 0,
        viewerReaction: null,
      },
      viewer: { canEdit: false, canDelete: false, canReply: false, canReact: false },
      removedByModerator: true,
    });
    expect(comment.body).toBe('Something rude');
  });

  it('changes nothing more the second time', () => {
    const once = commentTombstone(comment);
    expect(commentTombstone(once)).toEqual(once);
  });
});

describe('postFaces', () => {
  const person = (n: number): UserSummary => ({
    id: `u-${n}`,
    displayName: `Person ${n}`,
    jobTitle: null,
    department: null,
    photo: n % 2 === 0 ? { thumb: `/media/p-${n}/thumb`, large: `/media/p-${n}/large` } : null,
  });
  const counts = { like: 2, love: 0, celebrate: 1, thanks: 0, insightful: 0, funny: 0, sad: 0 };

  function post(overrides: Partial<PostFacesSource> = {}): PostFacesSource {
    return {
      reactions: { counts, total: 3, viewerReaction: null, recent: [person(1), person(2), person(3)] },
      seenCount: 57,
      recentlySeenBy: [person(4), person(5), person(6)],
      viewer: { canSeeSeenBy: true },
      ...overrides,
    };
  }

  it('gives the last reactors and viewers, in order, to a reader who may see who', () => {
    expect(postFaces(post())).toEqual({
      reactors: [person(1), person(2), person(3)],
      seenBy: [person(4), person(5), person(6)],
    });
  });

  it('gives everyone the reactors, and the viewers only to those who may see who', () => {
    const faces = postFaces(post({ viewer: { canSeeSeenBy: false } }));

    expect(faces.reactors).toEqual([person(1), person(2), person(3)]);
    expect(faces.seenBy).toEqual([]);
  });

  it('shows no reactors once nobody reacts, whatever is left in recent', () => {
    const faces = postFaces(
      post({ reactions: { counts, total: 0, viewerReaction: null, recent: [person(1)] } }),
    );

    expect(faces.reactors).toEqual([]);
  });

  it('shows no viewers while nobody has seen it, whatever is left in recentlySeenBy', () => {
    expect(postFaces(post({ seenCount: 0 })).seenBy).toEqual([]);
  });

  it('shows at most RECENT_PEOPLE of each', () => {
    const many = [1, 2, 3, 4, 5].map(person);
    const faces = postFaces(
      post({
        reactions: { counts, total: 14, viewerReaction: 'like', recent: many },
        recentlySeenBy: many,
      }),
    );

    expect(RECENT_PEOPLE).toBe(3);
    expect(faces.reactors).toEqual(many.slice(0, 3));
    expect(faces.seenBy).toEqual(many.slice(0, 3));
  });

  it('reads a post kept from before faces, with neither field, as having none', () => {
    const faces = postFaces({
      reactions: { counts, total: 3, viewerReaction: null },
      seenCount: 57,
      viewer: { canSeeSeenBy: true },
    });

    expect(faces).toEqual({ reactors: [], seenBy: [] });
  });

  it('takes a whole Post', () => {
    const whole = { ...post(), id: 'p-1', commentCount: 0 } as unknown as Post;
    expect(postFaces(whole).reactors).toHaveLength(3);
  });

  it('hands back its own arrays, so changing them leaves the post alone', () => {
    const source = post();
    const faces = postFaces(source);
    faces.reactors.pop();
    faces.seenBy.pop();

    expect(source.reactions.recent).toHaveLength(3);
    expect(source.recentlySeenBy).toHaveLength(3);
  });
});
