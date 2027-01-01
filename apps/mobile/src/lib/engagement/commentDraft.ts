// The comment bar's state without React: the composer's segments (as in the post composer, so a
// mention reads as a styled @Name and serialises with serializeMention), and what the bar is doing:
// a new comment, a reply, or an edit. A reply prefills a mention of the person being answered;
// replies to replies go under the same top-level comment, as the server attaches them there.
// Editing sets the draft aside and brings it back afterwards. A comment that wasn't sent comes back
// with its last try when that may have created it, so sending it unchanged reuses its
// Idempotency-Key, and sending something else asks first. Pure, so it can be unit-tested in Node.

import type { Comment, UserSummary } from '@beacon/core';
import { composerReducer, initialComposerState, type ComposerAction, type ComposerState } from '../composer/state';
import { canMention, normalizeSegments, segmentsFromSource, type Segment } from '../composer/segments';
import { commentChangedSinceUnclear, type CommentAttempt } from './commentSubmission';

export interface ReplyTarget {
  /** The top-level comment the reply goes under: the comment itself, or a reply's parent. */
  readonly parentId: string;
  /** The comment being answered, which may be a reply. */
  readonly commentId: string;
  readonly author: UserSummary;
}

export type CommentBarMode =
  | { readonly kind: 'new' }
  | { readonly kind: 'reply'; readonly target: ReplyTarget }
  | { readonly kind: 'edit'; readonly comment: Comment };

export interface CommentBarState {
  readonly composer: ComposerState;
  readonly mode: CommentBarMode;
  /** The mention a reply started with; while the draft is only this, the reply is untouched. */
  readonly prefill: readonly Segment[];
  /** A try of the comment in the bar that may have created it: sending it unchanged reuses its key. */
  readonly unclear: CommentAttempt | null;
  /** The draft set aside while editing a comment. */
  readonly stash: {
    readonly segments: readonly Segment[];
    readonly mode: CommentBarMode;
    readonly prefill: readonly Segment[];
    readonly unclear: CommentAttempt | null;
  } | null;
}

/** A comment leaving the bar, for the thread to send. */
export interface NewComment {
  /** Beacon Markdown, as sent. */
  readonly body: string;
  /** What the person wrote, to put back in the comment bar if it isn't sent. */
  readonly segments: readonly Segment[];
  readonly replyTo: ReplyTarget | null;
  /** An earlier try of this very comment that may have created it, whose key it reuses; null otherwise. */
  readonly unclear: CommentAttempt | null;
}

export type CommentBarAction =
  | { readonly type: 'composer'; readonly action: ComposerAction }
  /** Reply to this comment; `selfId` is the signed-in person, whom a reply never mentions. */
  | { readonly type: 'reply'; readonly comment: Comment; readonly selfId: string | null }
  | { readonly type: 'edit'; readonly comment: Comment }
  /** Cancel the reply or the edit. */
  | { readonly type: 'cancel' }
  /** The comment was sent, or the edit saved. */
  | { readonly type: 'sent' }
  /** A comment that wasn't sent, back in the bar to edit, with its last try if that may have created it. */
  | { readonly type: 'restore'; readonly segments: readonly Segment[]; readonly replyTo: ReplyTarget | null; readonly unclear: CommentAttempt | null };

export const initialCommentBar: CommentBarState = { composer: initialComposerState, mode: { kind: 'new' }, prefill: [], unclear: null, stash: null };

export function replyTargetFor(comment: Comment): ReplyTarget {
  return { parentId: comment.parentId ?? comment.id, commentId: comment.id, author: comment.author };
}

export function replyingToLabel(target: ReplyTarget): string {
  return `Replying to ${target.author.displayName}`;
}

/** What a reply starts with: a mention of the person answered, unless that's the person replying (or they can't be mentioned). */
export function replyPrefill(target: ReplyTarget, selfId: string | null): Segment[] {
  const { author } = target;
  if (author.id === selfId || !canMention(author)) return [];
  return [
    { kind: 'mention', userId: author.id, name: author.displayName },
    { kind: 'text', text: ' ' },
  ];
}

const sameSegments = (a: readonly Segment[], b: readonly Segment[]) => JSON.stringify(normalizeSegments(a)) === JSON.stringify(normalizeSegments(b));

/** Nothing written, or only the mention the reply started with. */
const untouched = (segments: readonly Segment[], prefill: readonly Segment[]) => normalizeSegments(segments).length === 0 || sameSegments(segments, prefill);

const mentions = (segments: readonly Segment[], userId: string) => segments.some((segment) => segment.kind === 'mention' && segment.userId === userId);

function load(state: CommentBarState, segments: readonly Segment[]): ComposerState {
  return composerReducer(state.composer, { type: 'load', segments: normalizeSegments(segments) });
}

const NEW: CommentBarMode = { kind: 'new' };

export function commentBarReducer(state: CommentBarState, action: CommentBarAction): CommentBarState {
  switch (action.type) {
    case 'composer':
      return { ...state, composer: composerReducer(state.composer, action.action) };
    case 'reply': {
      const target = replyTargetFor(action.comment);
      const prefill = replyPrefill(target, action.selfId);
      // An edit in progress is left first, with the draft it set aside.
      const base = state.mode.kind === 'edit' && state.stash !== null ? state.stash : { segments: state.composer.segments, prefill: state.prefill, unclear: state.unclear };
      let next: readonly Segment[];
      if (untouched(base.segments, base.prefill)) next = prefill;
      else if (prefill.length === 0 || mentions(base.segments, target.author.id)) next = base.segments;
      else next = [...prefill, ...base.segments];
      return { composer: load(state, next), mode: { kind: 'reply', target }, prefill, unclear: base.unclear, stash: null };
    }
    case 'edit': {
      // Editing another comment keeps the draft that was set aside first.
      const stash = state.mode.kind === 'edit' ? state.stash : { segments: state.composer.segments, mode: state.mode, prefill: state.prefill, unclear: state.unclear };
      return { composer: load(state, segmentsFromSource(action.comment.body)), mode: { kind: 'edit', comment: action.comment }, prefill: [], unclear: null, stash };
    }
    case 'cancel':
      switch (state.mode.kind) {
        case 'edit':
          return fromStash(state);
        case 'reply':
          // An untouched prefill goes with the reply; anything written stays.
          return { ...state, composer: untouched(state.composer.segments, state.prefill) ? load(state, []) : state.composer, mode: NEW, prefill: [], stash: null };
        case 'new':
          return state;
      }
      break;
    case 'sent':
      if (state.mode.kind === 'edit') return fromStash(state);
      return { composer: load(state, []), mode: NEW, prefill: [], unclear: null, stash: null };
    case 'restore':
      return {
        composer: load(state, action.segments),
        mode: action.replyTo === null ? NEW : { kind: 'reply', target: action.replyTo },
        prefill: [],
        unclear: action.unclear,
        stash: null,
      };
  }
  return state;
}

/** The draft set aside for an edit, back in the bar. */
function fromStash(state: CommentBarState): CommentBarState {
  const stash = state.stash ?? { segments: [], mode: NEW, prefill: [], unclear: null };
  return { composer: load(state, stash.segments), mode: stash.mode, prefill: stash.prefill, unclear: stash.unclear, stash: null };
}

/**
 * What Send does with a new comment or reply whose checked body is `body`: the comment to send, and
 * the earlier try when this comment differs from it, which could then be posted as well (ask first).
 * The same comment goes with the earlier try, so it reuses its key.
 */
export function commentToSend(bar: CommentBarState, body: string): { readonly comment: NewComment; readonly earlier: CommentAttempt | null } {
  const replyTo = bar.mode.kind === 'reply' ? bar.mode.target : null;
  // The bar only holds tries of comments on its own post.
  const earlier = bar.unclear === null ? null : commentChangedSinceUnclear(bar.unclear, { postId: bar.unclear.postId, body, parentId: replyTo?.parentId ?? null });
  return { comment: { body, segments: bar.composer.segments, replyTo, unclear: earlier === null ? bar.unclear : null }, earlier };
}

/**
 * Whether the post's screen shows the comment bar: for people who can comment, and while editing a
 * comment, which authors who left an open group can still do.
 */
export function commentBarVisible(canComment: boolean, bar: Pick<CommentBarState, 'mode'>): boolean {
  return canComment || bar.mode.kind === 'edit';
}

/** In place of the bar: why the person can't comment, once the group is known (`archived` is null until then). */
export function commentsClosedMessage(groupName: string, archived: boolean | null): string {
  if (archived === null) return 'You can’t comment on this post.';
  return archived ? 'This group is archived, so nobody can comment.' : `Only members of ‘${groupName}’ can comment.`;
}
