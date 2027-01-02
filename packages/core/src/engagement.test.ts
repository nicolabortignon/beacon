import { describe, expect, it } from 'vitest';
import { commentTombstone, REACTION_TYPES, type Comment } from './engagement';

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
