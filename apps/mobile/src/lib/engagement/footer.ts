// What a post card's engagement footer shows, from the post's counts and the server's viewer flags:
// the summary line (reactions, "N comments", "Seen by N") and the React and Comment buttons. Pure, so
// it can be unit-tested in Node.

import type { Post, ReactionSummary } from '@beacon/core';

export interface PostFooter {
  /** The line with the reaction summary, comment count and seen count. */
  readonly summary: boolean;
  /** "N comments": a link to the post, plain text on the post's own screen, or nothing. */
  readonly comments: 'link' | 'text' | null;
  /** "Seen by N": a link to the list for the author and the group's admins and moderators, text for everyone else. */
  readonly seenBy: 'link' | 'text' | null;
  readonly react: boolean;
  readonly comment: boolean;
}

export function postFooter(post: Pick<Post, 'commentCount' | 'seenCount' | 'viewer'>, reactions: ReactionSummary, options: { readonly onPostScreen: boolean }): PostFooter {
  const comments = post.commentCount > 0 ? (options.onPostScreen ? 'text' : 'link') : null;
  const seenBy = post.seenCount > 0 ? (post.viewer.canSeeSeenBy ? 'link' : 'text') : null;
  return {
    summary: reactions.total > 0 || comments !== null || seenBy !== null,
    comments,
    seenBy,
    react: post.viewer.canReact,
    comment: post.viewer.canComment,
  };
}
