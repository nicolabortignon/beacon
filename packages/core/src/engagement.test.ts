import { describe, expect, expectTypeOf, it } from 'vitest';
import contract from '../../../contracts/openapi.json?raw';
import type { UserSummary } from './accounts';
import type { Post } from './groups';
import {
  commentTombstone,
  postFaces,
  REACTION_TYPES,
  RECENT_PEOPLE,
  type Comment,
  type PostFacesSource,
} from './engagement';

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

const person = (n: number): UserSummary => ({
  id: `u-${n}`,
  displayName: `Person ${n}`,
  jobTitle: null,
  department: null,
  photo: null,
});

/** A post as `postFaces` reads it: 14 reactions, the last by `recent`; seen by 57, the last `seen`. */
function post(
  options: {
    total?: number;
    recent?: UserSummary[];
    seenCount?: number;
    seen?: UserSummary[];
    canSeeSeenBy?: boolean;
  } = {},
): PostFacesSource {
  return {
    reactions: {
      total: options.total ?? 14,
      recent: options.recent ?? [person(1), person(2), person(3)],
    },
    seenCount: options.seenCount ?? 57,
    recentlySeenBy: options.seen ?? [person(4), person(5), person(6)],
    viewer: { canSeeSeenBy: options.canSeeSeenBy ?? true },
  };
}

describe('postFaces', () => {
  it('gives the last reactors and, to those who may see who, the last people to see it', () => {
    expect(postFaces(post())).toEqual({
      reactors: [person(1), person(2), person(3)],
      seenBy: [person(4), person(5), person(6)],
    });
  });

  it('keeps the server\'s order, newest first', () => {
    const faces = postFaces(post({ recent: [person(3), person(1)], seen: [person(6), person(4)] }));
    expect(faces.reactors.map((p) => p.id)).toEqual(['u-3', 'u-1']);
    expect(faces.seenBy.map((p) => p.id)).toEqual(['u-6', 'u-4']);
  });

  it('gives no one who has seen it to a reader who may not see who, whatever the post says', () => {
    const faces = postFaces(post({ canSeeSeenBy: false }));
    expect(faces.seenBy).toEqual([]);
    expect(faces.reactors).toHaveLength(3);
  });

  it('gives no faces without reactions or views, whatever the lists hold', () => {
    expect(postFaces(post({ total: 0 })).reactors).toEqual([]);
    expect(postFaces(post({ seenCount: 0 })).seenBy).toEqual([]);
  });

  it('gives at most three of each', () => {
    const many = [1, 2, 3, 4, 5].map(person);
    const faces = postFaces(post({ recent: many, seen: many }));
    expect(RECENT_PEOPLE).toBe(3);
    expect(faces.reactors).toEqual(many.slice(0, RECENT_PEOPLE));
    expect(faces.seenBy).toEqual(many.slice(0, RECENT_PEOPLE));
  });

  it('keeps as many as the contract says the server sends', () => {
    // A limit changed on the server alone changes the contract's `maxItems`, and fails here.
    const schemas = JSON.parse(contract).components.schemas;
    const added = schemas.PostReactionSummary.allOf.find(
      (part: { properties?: Record<string, unknown> }) => part.properties?.recent,
    );
    expect(added.properties.recent.maxItems).toBe(RECENT_PEOPLE);
    expect(schemas.Post.properties.recentlySeenBy.maxItems).toBe(RECENT_PEOPLE);
    expect(schemas.ReactionsChangedData.properties.recent.maxItems).toBe(RECENT_PEOPLE);
  });

  it('reads a post kept from before faces, or from an older server, as having none', () => {
    const old: PostFacesSource = {
      reactions: { total: 2 },
      seenCount: 5,
      viewer: { canSeeSeenBy: true },
    };
    expect(postFaces(old)).toEqual({ reactors: [], seenBy: [] });
  });

  it('takes a whole post', () => {
    expectTypeOf<Post>().toExtend<PostFacesSource>();
  });

  it('hands back lists of its own, so changing them leaves the post alone', () => {
    const source = post();
    const faces = postFaces(source);
    faces.reactors.pop();
    faces.seenBy.pop();
    expect(source.reactions.recent).toHaveLength(3);
    expect(source.recentlySeenBy).toHaveLength(3);
  });
});
