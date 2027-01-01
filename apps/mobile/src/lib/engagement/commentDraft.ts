// The comment bar's state without React: the composer's segments (as in the post composer, so a
// mention reads as a styled @Name and serialises with serializeMention), and what the bar is doing:
// a new comment, a reply, or an edit. A reply prefills a mention of the person being answered;
// replies to replies go under the same top-level comment, as the server attaches them there.
// Editing sets the draft aside and brings it back afterwards. Pure, so it can be unit-tested in Node.

import type { Comment, UserSummary } from '@beacon/core';
import { composerReducer, initialComposerState, type ComposerAction, type ComposerState } from '../composer/state';
import { canMention, normalizeSegments, segmentsFromSource, type Segment } from '../composer/segments';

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
  /** The draft set aside while editing a comment. */
  readonly stash: { readonly segments: readonly Segment[]; readonly mode: CommentBarMode; readonly prefill: readonly Segment[] } | null;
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
  /** A comment that wasn't sent, back in the bar to edit. */
  | { readonly type: 'restore'; readonly segments: readonly Segment[]; readonly replyTo: ReplyTarget | null };

export const initialCommentBar: CommentBarState = { composer: initialComposerState, mode: { kind: 'new' }, prefill: [], stash: null };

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
      const base = state.mode.kind === 'edit' && state.stash !== null ? state.stash : { segments: state.composer.segments, prefill: state.prefill };
      let next: readonly Segment[];
      if (untouched(base.segments, base.prefill)) next = prefill;
      else if (prefill.length === 0 || mentions(base.segments, target.author.id)) next = base.segments;
      else next = [...prefill, ...base.segments];
      return { composer: load(state, next), mode: { kind: 'reply', target }, prefill, stash: null };
    }
    case 'edit': {
      // Editing another comment keeps the draft that was set aside first.
      const stash = state.mode.kind === 'edit' ? state.stash : { segments: state.composer.segments, mode: state.mode, prefill: state.prefill };
      return { composer: load(state, segmentsFromSource(action.comment.body)), mode: { kind: 'edit', comment: action.comment }, prefill: [], stash };
    }
    case 'cancel':
      switch (state.mode.kind) {
        case 'edit': {
          const stash = state.stash ?? { segments: [], mode: NEW, prefill: [] };
          return { composer: load(state, stash.segments), mode: stash.mode, prefill: stash.prefill, stash: null };
        }
        case 'reply':
          // An untouched prefill goes with the reply; anything written stays.
          return { composer: untouched(state.composer.segments, state.prefill) ? load(state, []) : state.composer, mode: NEW, prefill: [], stash: null };
        case 'new':
          return state;
      }
      break;
    case 'sent':
      if (state.mode.kind === 'edit' && state.stash !== null) {
        return { composer: load(state, state.stash.segments), mode: state.stash.mode, prefill: state.stash.prefill, stash: null };
      }
      return { composer: load(state, []), mode: NEW, prefill: [], stash: null };
    case 'restore':
      return { composer: load(state, action.segments), mode: action.replyTo === null ? NEW : { kind: 'reply', target: action.replyTo }, prefill: [], stash: null };
  }
  return state;
}
