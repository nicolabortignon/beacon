import {REACTION_TYPES, type ReactionSummary, type ReactionType} from '@beacon/core';
import {plural} from '../../lib/format';

/** Each reaction's name: its button's accessible name, and what screen readers hear. */
export const REACTION_LABELS: Readonly<Record<ReactionType, string>> = {
  like: 'Like',
  love: 'Love',
  celebrate: 'Celebrate',
  thanks: 'Thanks',
  insightful: 'Insightful',
  funny: 'Funny',
  sad: 'Sad'
};

const list = new Intl.ListFormat('en-GB', {type: 'conjunction'});

/** A summary with nothing in it, as a new comment has. */
export function noReactions(): ReactionSummary {
  return {
    counts: {like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0},
    total: 0,
    viewerReaction: null
  };
}

/** The most used reactions, most first (ties in display order), leaving out unused ones. */
export function topReactions(summary: ReactionSummary, limit = 3): ReactionType[] {
  // A stable sort of a fresh array: ties stay in display order.
  return REACTION_TYPES.filter(type => summary.counts[type] > 0)
    .sort((a, b) => summary.counts[b] - summary.counts[a])
    .slice(0, limit);
}

/**
 * The summary once the viewer's reaction is `next` (null: none), as the server will count it.
 * Anything else it holds (a post's faces) stays until the server's answer replaces it.
 */
export function withViewerReaction<S extends ReactionSummary>(
  summary: S,
  next: ReactionType | null
): S {
  const previous = summary.viewerReaction;
  if (previous === next) return summary;
  const counts = {...summary.counts};
  let total = summary.total;
  if (previous !== null) {
    counts[previous] = Math.max(0, counts[previous] - 1);
    total = Math.max(0, total - 1);
  }
  if (next !== null) {
    counts[next] += 1;
    total += 1;
  }
  return {...summary, counts, total, viewerReaction: next};
}

/** "7 reactions: Like, Love and Celebrate": the total and the most used, as shown. */
export function describeReactions(summary: ReactionSummary): string {
  const top = topReactions(summary).map(type => REACTION_LABELS[type]);
  return `${plural(summary.total, 'reaction', 'reactions')}: ${list.format(top)}`;
}
