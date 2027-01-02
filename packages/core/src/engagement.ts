/**
 * Beacon engagement API (v0.0.4): comments, reactions, seen-by and polls.
 *
 * Mirrors the contract in docs/plans/2026-12-31-v0.0.4-engagement-media.md. Once the server
 * implements it, a contract check compares these with the types generated from its OpenAPI
 * contract (@beacon/api). All timestamps are RFC 3339 strings; all IDs are UUIDv7 strings.
 */

import type { Page, UserSummary } from './accounts';
import type { Post, PostViewer } from './groups';

/** Beacon's reaction set. */
export type ReactionType =
  'like' | 'love' | 'celebrate' | 'thanks' | 'insightful' | 'funny' | 'sad';

/** Display order. Clients map each type to its emoji and label (see `REACTION_EMOJI`). */
export const REACTION_TYPES: readonly ReactionType[] = [
  'like',
  'love',
  'celebrate',
  'thanks',
  'insightful',
  'funny',
  'sad',
];

/** Emoji for each reaction, drawn with the platform's own emoji font; nothing is downloaded. */
export const REACTION_EMOJI: Readonly<Record<ReactionType, string>> = {
  like: '👍',
  love: '❤️',
  celebrate: '🎉',
  thanks: '🙏',
  insightful: '💡',
  funny: '😄',
  sad: '😢',
};

/** Reactions on a post or comment. `counts` always has all seven types, zeros included. */
export interface ReactionSummary {
  counts: Record<ReactionType, number>;
  total: number;
  viewerReaction: ReactionType | null;
}

/**
 * The most people a post's faces list, in `reactions.recent` and `recentlySeenBy`: the contract's
 * `maxItems` for both (checked in engagement.test.ts), which the server checks against its own.
 */
export const RECENT_PEOPLE = 3;

/**
 * A post's reactions: the counts, and the last people to react. An intersection, as the contract
 * spells it (`ReactionSummary` flattened, plus `recent`), so a `Post` holding one compares as the
 * contract's.
 */
export type PostReactionSummary = ReactionSummary & {
  /** At most 3, newest first, whatever their reaction, as "Who reacted" lists them. */
  recent: UserSummary[];
};

/**
 * What `postFaces` reads of a post. Structural, so a post kept from before faces, or sent by an
 * older server, type-checks: its missing `reactions.recent` and `recentlySeenBy` read as none.
 */
export type PostFacesSource = Pick<Post, 'seenCount'> & {
  reactions: Pick<ReactionSummary, 'total'> & { recent?: readonly UserSummary[] | null };
  recentlySeenBy?: readonly UserSummary[] | null;
  viewer: Pick<PostViewer, 'canSeeSeenBy'>;
};

/** The faces a post shows: beside its reactions, and beside "Seen by". */
export interface PostFaces {
  /** The last people to react, newest first, while it has reactions. */
  reactors: UserSummary[];
  /** The last people to see it, newest first: only for a reader who may see who, once seen. */
  seenBy: UserSummary[];
}

/**
 * A post's faces, as the web and the mobile app draw them (Canopus slice 5): `reactions.recent`
 * while `reactions.total > 0`, and `recentlySeenBy` only with `viewer.canSeeSeenBy` and
 * `seenCount > 0`; each at most `RECENT_PEOPLE`, in the server's order, and missing as `[]`.
 */
export function postFaces(post: PostFacesSource): PostFaces {
  const reactors = post.reactions.total > 0 ? (post.reactions.recent ?? []) : [];
  const seenBy =
    post.viewer.canSeeSeenBy && post.seenCount > 0 ? (post.recentlySeenBy ?? []) : [];
  return {
    reactors: reactors.slice(0, RECENT_PEOPLE),
    seenBy: seenBy.slice(0, RECENT_PEOPLE),
  };
}

/**
 * `PUT /posts/{id}/reaction` and `PUT /comments/{id}/reaction`. A post's answer is a
 * `PostReactionSummary`, a comment's a `ReactionSummary`.
 */
export interface SetReactionRequest {
  type: ReactionType;
}

export interface Reactor {
  user: UserSummary;
  type: ReactionType;
  reactedAt: string;
}

/** `GET /posts/{id}/reactions` and `GET /comments/{id}/reactions`: newest first, `?type=` filters. */
export type ReactorsPage = Page<Reactor>;

export interface CommentViewer {
  canEdit: boolean;
  canDelete: boolean;
  canReply: boolean;
  canReact: boolean;
}

export interface Comment {
  id: string;
  postId: string;
  /** The top-level comment this replies to; null for top-level comments. Replies are one level deep. */
  parentId: string | null;
  author: UserSummary;
  /** Beacon Markdown source. Parse it with `parseBeaconMarkdown`; never render it as HTML. */
  body: string;
  createdAt: string;
  editedAt: string | null;
  /** Replies listed under it, tombstones included; 0 for replies. */
  replyCount: number;
  reactions: ReactionSummary;
  viewer: CommentViewer;
  /**
   * A moderator removed it (Eltanin): a tombstone in its place, "Removed by a moderator", with its
   * author and time, `body` `''`, `editedAt` null, no reactions and every `viewer` flag false. Its
   * replies stay under it; its thread takes no new ones.
   */
  removedByModerator: boolean;
}

/**
 * A comment as its tombstone, once a moderator removed it (Eltanin): what the server lists in its
 * place, with its author, time, place and reply count kept and nothing else of it. The apps turn a
 * comment into this in place when `comment.deleted` says `removedByModerator`.
 */
export function commentTombstone(comment: Comment): Comment {
  const counts = Object.fromEntries(REACTION_TYPES.map((type) => [type, 0])) as Record<
    ReactionType,
    number
  >;
  return {
    ...comment,
    body: '',
    editedAt: null,
    reactions: { counts, total: 0, viewerReaction: null },
    viewer: { canEdit: false, canDelete: false, canReply: false, canReact: false },
    removedByModerator: true,
  };
}

/**
 * `GET /posts/{id}/comments?before=&limit=`: top-level comments, newest page first and oldest
 * first within a page. `olderCursor` loads the page before; `total` counts the top-level comments listed, tombstones included.
 */
export interface CommentsPage {
  items: Comment[];
  olderCursor: string | null;
  total: number;
}

/** `GET /comments/{id}/replies`: oldest first. */
export type RepliesPage = Page<Comment>;

/**
 * `POST /posts/{id}/comments`, with an optional `Idempotency-Key` header. A `parentId` that names
 * a reply attaches the new comment to that reply's parent.
 */
export interface CreateCommentRequest {
  body: string;
  parentId?: string | null;
}

/** `PATCH /comments/{id}` */
export interface UpdateCommentRequest {
  body: string;
}

/** Comment body limits, enforced by the server and mirrored by composers. */
export const COMMENT_LIMITS = {
  maxLength: 8_000,
  maxMentions: 50,
  maxHashtags: 30,
} as const;

/** `POST /post-views`: 1–50 post IDs; unreadable posts and the caller's own are ignored. */
export interface SeenPostsRequest {
  postIds: string[];
}

export interface SeenByEntry {
  user: UserSummary;
  seenAt: string;
}

/** `GET /posts/{id}/seen-by`: newest first; for the author and the group's admins and moderators. */
export interface SeenByPage extends Page<SeenByEntry> {
  total: number;
}

export const SEEN_LIMITS = {
  maxPostIds: 50,
  /** Share of a post that must be on screen… */
  visibleFraction: 0.5,
  /** …for this long before it counts as seen. */
  visibleMs: 1_000,
  /** Clients send batched reports at least this often, and when the page or app is hidden. */
  flushMs: 5_000,
} as const;

export interface PollOption {
  id: string;
  text: string;
  voteCount: number;
}

export interface PollViewer {
  canVote: boolean;
  canClose: boolean;
}

export interface Poll {
  options: PollOption[];
  multipleChoice: boolean;
  /** When the poll closes by itself, or null if it stays open until someone closes it. */
  closesAt: string | null;
  /** When it closed (by hand, or `closesAt` once passed); null while open. */
  closedAt: string | null;
  voterCount: number;
  /** Option IDs the caller voted for. */
  viewerVotes: string[];
  viewer: PollViewer;
}

/** The `poll` field of `CreatePostRequest`. */
export interface PollInput {
  options: string[];
  multipleChoice?: boolean;
  closesAt?: string | null;
}

/** `PUT /posts/{id}/poll/votes`: replaces the caller's votes. */
export interface VoteRequest {
  optionIds: string[];
}

export interface Voter {
  user: UserSummary;
  votedAt: string;
}

/** `GET /posts/{id}/poll/options/{optionId}/voters`: newest first. */
export type VotersPage = Page<Voter>;

export const POLL_LIMITS = {
  minOptions: 2,
  maxOptions: 10,
  optionMaxLength: 100,
  minDurationMinutes: 5,
  maxDurationDays: 90,
} as const;
