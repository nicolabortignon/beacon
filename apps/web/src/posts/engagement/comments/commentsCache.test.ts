import type {Comment, Post} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {createQueryClient} from '../../../lib/queryClient';
import {postKeys} from '../../../lib/posts';
import {owner, postFixture, summaryOf} from '../../../test/fixtures';
import {noReactions} from '../reactions';
import {
  appendComment,
  commentAdded,
  commentKeys,
  commentRemoved,
  type CommentsData,
  commentsInOrder,
  removeComment,
  type RepliesData,
  repliesInOrder,
  replaceComment
} from './commentsCache';

const post = postFixture(1, {commentCount: 3});

function comment(n: number, fields: Partial<Comment> = {}): Comment {
  return {
    id: `0190a5d3-0000-7000-d000-${String(n).padStart(12, '0')}`,
    postId: post.id,
    parentId: null,
    author: summaryOf(owner),
    body: `Comment ${n}`,
    createdAt: '2026-12-30T10:00:00Z',
    editedAt: null,
    replyCount: 0,
    reactions: noReactions(),
    viewer: {canEdit: true, canDelete: true, canReply: true, canReact: true},
    removedByModerator: false,
    ...fields
  };
}

function seeded() {
  const queryClient = createQueryClient();
  queryClient.setQueryData<Post>(postKeys.detail(post.id), post);
  // Newest page first; oldest first within each page.
  queryClient.setQueryData<CommentsData>(commentKeys.list(post.id), {
    pages: [
      {items: [comment(3, {replyCount: 1}), comment(4)], olderCursor: 'older', total: 3},
      {items: [comment(1)], olderCursor: null, total: 3}
    ],
    pageParams: [null, 'older']
  });
  queryClient.setQueryData<RepliesData>(commentKeys.replies(comment(3).id), {
    pages: [{items: [comment(5, {parentId: comment(3).id})], nextCursor: null}],
    pageParams: [null]
  });
  return queryClient;
}

const topLevel = (queryClient: ReturnType<typeof seeded>) =>
  commentsInOrder(queryClient.getQueryData(commentKeys.list(post.id))).map(item => item.body);
const replies = (queryClient: ReturnType<typeof seeded>) =>
  repliesInOrder(queryClient.getQueryData(commentKeys.replies(comment(3).id))).map(
    item => item.body
  );
const count = (queryClient: ReturnType<typeof seeded>) =>
  queryClient.getQueryData<Post>(postKeys.detail(post.id))?.commentCount;
const total = (queryClient: ReturnType<typeof seeded>) =>
  queryClient.getQueryData<CommentsData>(commentKeys.list(post.id))?.pages[0]?.total;

describe('comments cache', () => {
  it('reads top-level comments oldest first, across pages', () => {
    expect(topLevel(seeded())).toEqual(['Comment 1', 'Comment 3', 'Comment 4']);
  });

  it('adds a new comment at the end and counts it', () => {
    const queryClient = seeded();
    const added = comment(6);

    expect(appendComment(queryClient, added)).toBe(true);
    commentAdded(queryClient, added);

    expect(topLevel(queryClient)).toEqual(['Comment 1', 'Comment 3', 'Comment 4', 'Comment 6']);
    expect(count(queryClient)).toBe(4);
    expect(total(queryClient)).toBe(4);
  });

  it('adds a reply at the end of its thread, counting it on the post and the thread', () => {
    const queryClient = seeded();
    const reply = comment(7, {parentId: comment(3).id});

    appendComment(queryClient, reply);
    commentAdded(queryClient, reply);

    expect(replies(queryClient)).toEqual(['Comment 5', 'Comment 7']);
    expect(count(queryClient)).toBe(4);
    expect(total(queryClient)).toBe(3);
    expect(commentsInOrder(queryClient.getQueryData(commentKeys.list(post.id)))[1]?.replyCount).toBe(2);
  });

  it('replaces a comment being sent with the one the server kept', () => {
    const queryClient = seeded();
    const pending = comment(6, {id: 'pending:abc'});
    appendComment(queryClient, pending);

    expect(replaceComment(queryClient, pending, comment(6, {body: 'Kept'}))).toBe(true);

    expect(topLevel(queryClient)).toEqual(['Comment 1', 'Comment 3', 'Comment 4', 'Kept']);
    expect(replaceComment(queryClient, pending, comment(6))).toBe(false);
  });

  it('removes a top-level comment, uncounting its replies too', () => {
    const queryClient = seeded();
    const withReply = comment(3, {replyCount: 1});

    removeComment(queryClient, withReply);
    commentRemoved(queryClient, withReply);

    expect(topLevel(queryClient)).toEqual(['Comment 1', 'Comment 4']);
    expect(count(queryClient)).toBe(1);
    expect(total(queryClient)).toBe(2);
  });

  it('removes a reply from its thread', () => {
    const queryClient = seeded();
    const reply = comment(5, {parentId: comment(3).id});

    removeComment(queryClient, reply);
    commentRemoved(queryClient, reply);

    expect(replies(queryClient)).toEqual([]);
    expect(count(queryClient)).toBe(2);
    expect(commentsInOrder(queryClient.getQueryData(commentKeys.list(post.id)))[1]?.replyCount).toBe(0);
  });

  it('shows a comment once, even when a later page brings it again', () => {
    const queryClient = seeded();
    appendComment(queryClient, comment(1));

    expect(topLevel(queryClient)).toEqual(['Comment 1', 'Comment 3', 'Comment 4']);
  });

  it('moves a reply written before its thread had loaded to its place once it loads', () => {
    const queryClient = seeded();
    const parentId = comment(3).id;
    queryClient.setQueryData<RepliesData>(commentKeys.replies(parentId), {
      pages: [{items: [comment(5, {parentId})], nextCursor: 'newer'}],
      pageParams: [null]
    });
    const mine = comment(8, {parentId});
    appendComment(queryClient, mine);
    expect(replies(queryClient)).toEqual(['Comment 5', 'Comment 8']);

    // The rest of the thread, which ends with the new reply.
    queryClient.setQueryData<RepliesData>(commentKeys.replies(parentId), data => ({
      pages: [...data!.pages, {items: [comment(6, {parentId}), mine], nextCursor: null}],
      pageParams: [...data!.pageParams, 'newer']
    }));
    expect(replies(queryClient)).toEqual(['Comment 5', 'Comment 6', 'Comment 8']);
  });
});
