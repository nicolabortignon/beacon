import type {
  Comment,
  CommentsPage,
  CommentViewer,
  Poll,
  PollOption,
  PostReactionSummary,
  ReactionSummary,
  ReactionType,
  UserSummary
} from '@beacon/core';
import {member, noReactionsFixture, postId, summaryOf} from './fixtures';

// Comments, reactions and polls (v0.0.4), built on fixtures.ts.

/** Reactions with these counts (the rest zero), and the reader's own, if any. */
export function reactionsFixture(
  counts: Partial<Record<ReactionType, number>> = {},
  viewerReaction: ReactionType | null = null
): ReactionSummary {
  const all = {...noReactionsFixture().counts, ...counts};
  return {
    counts: all,
    total: Object.values(all).reduce((sum, count) => sum + count, 0),
    viewerReaction
  };
}

/** A post's reactions: `reactionsFixture`'s, with the last people to react (none by default). */
export function postReactionsFixture(
  counts: Partial<Record<ReactionType, number>> = {},
  viewerReaction: ReactionType | null = null,
  recent: UserSummary[] = []
): PostReactionSummary {
  return {...reactionsFixture(counts, viewerReaction), recent};
}

/** Comment IDs grow with `n`, as UUIDv7s grow with time. */
export function commentId(n: number): string {
  return `0190a5d3-0000-7000-d000-${String(n).padStart(12, '0')}`;
}

/** A comment on post 1 by Theo Mensah, that the reader may only read unless `viewer` says more. */
export function commentFixture(
  n: number,
  fields: Partial<Omit<Comment, 'viewer'>> & {viewer?: Partial<CommentViewer>} = {}
): Comment {
  const {viewer, ...rest} = fields;
  return {
    id: commentId(n),
    postId: postId(1),
    parentId: null,
    author: summaryOf(member),
    body: `Comment number ${n}`,
    createdAt: new Date(Date.UTC(2026, 11, 30, 10, 0, n)).toISOString(),
    editedAt: null,
    replyCount: 0,
    reactions: noReactionsFixture(),
    removedByModerator: false,
    ...rest,
    viewer: {canEdit: false, canDelete: false, canReply: false, canReact: false, ...viewer}
  };
}

export function commentsPageFixture(
  items: Comment[],
  {olderCursor = null, total = items.length}: {olderCursor?: string | null; total?: number} = {}
): CommentsPage {
  return {items, olderCursor, total};
}

export function pollOptionId(n: number): string {
  return `0190a5d3-0000-7000-e000-${String(n).padStart(12, '0')}`;
}

/** A poll's options, numbered from 1, with these vote counts. */
export function pollOptionsFixture(votes: number[], texts?: string[]): PollOption[] {
  return votes.map((voteCount, index) => ({
    id: pollOptionId(index + 1),
    text: texts?.[index] ?? `Option ${index + 1}`,
    voteCount
  }));
}

/** An open, single-choice poll the reader hasn't voted in and may vote in. */
export function pollFixture(fields: Partial<Omit<Poll, 'viewer'>> & {viewer?: Partial<Poll['viewer']>} = {}): Poll {
  const {viewer, ...rest} = fields;
  const options = rest.options ?? pollOptionsFixture([0, 0]);
  return {
    options,
    multipleChoice: false,
    closesAt: null,
    closedAt: null,
    voterCount: options.reduce((sum, option) => sum + option.voteCount, 0),
    viewerVotes: [],
    ...rest,
    viewer: {canVote: true, canClose: false, ...viewer}
  };
}
