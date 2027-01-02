// Test data shared by the app's tests. Only tests import this file, so none of it ships.

import type { Post, PostViewer, ReactionSummary } from '@beacon/core';

/** No reactions: all seven counts zero, and none of the person's own. */
export function noReactionsFixture(): ReactionSummary {
  return {
    counts: { like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 },
    total: 0,
    viewerReaction: null,
  };
}

/**
 * The parts v0.0.4 adds to a post, as the server answers until engagement and media arrive: no
 * attachments, link preview or poll, no reactions, comments or views, and so no faces.
 */
export function postPlaceholders(): Pick<
  Post,
  'attachments' | 'linkPreview' | 'linkPreviewOff' | 'poll' | 'reactions' | 'commentCount' | 'seenCount' | 'recentlySeenBy'
> {
  return {
    attachments: [],
    linkPreview: null,
    linkPreviewOff: false,
    poll: null,
    reactions: { ...noReactionsFixture(), recent: [] },
    commentCount: 0,
    seenCount: 0,
    recentlySeenBy: [],
  };
}

/** A post's viewer flags: all off, apart from those `flags` turns on. */
export function postViewer(flags: Partial<PostViewer> = {}): PostViewer {
  return {
    canEdit: false,
    canDelete: false,
    canPin: false,
    canComment: false,
    canReact: false,
    canSeeSeenBy: false,
    saved: false,
    following: false,
    muted: false,
    ...flags,
  };
}
