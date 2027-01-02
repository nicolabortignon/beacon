// Reactions without React: the labels, the summary a post or comment shows, and keeping a reaction
// in step with the server. A choice shows at once; requests go one at a time, and when one is
// answered the latest choice is sent if it differs, so quick taps can't arrive out of order. A failed
// request goes back to what the server last said. Copy is British English. Pure, so it can be
// unit-tested in Node.

import { REACTION_EMOJI, REACTION_TYPES, type ReactionSummary, type ReactionType } from '@beacon/core';
import { API_TIMEOUT_MS } from '../api';

/** Each reaction's label: its accessible name, and the text beside its emoji. */
export const REACTION_LABELS: Readonly<Record<ReactionType, string>> = {
  like: 'Like',
  love: 'Love',
  celebrate: 'Celebrate',
  thanks: 'Thanks',
  insightful: 'Insightful',
  funny: 'Funny',
  sad: 'Sad',
};

const number = (value: number) => value.toLocaleString('en-GB');

/**
 * The summary with the person's reaction replaced by `next` (null removes it): their count moves
 * from one type to the other. Counts never go below zero, even when the summary was behind.
 * Anything else it holds (a post's faces) stays until the server's answer replaces it.
 */
export function withReaction<S extends ReactionSummary>(summary: S, next: ReactionType | null): S {
  const previous = summary.viewerReaction;
  if (previous === next) return summary;
  const counts = { ...summary.counts };
  let total = summary.total;
  if (previous !== null && counts[previous] > 0) {
    counts[previous] -= 1;
    total = Math.max(0, total - 1);
  }
  if (next !== null) {
    counts[next] += 1;
    total += 1;
  }
  return { ...summary, counts, total, viewerReaction: next };
}

/** What a tap on the reaction button chooses: Like, or no reaction when the person has one. */
export function tapReaction(summary: ReactionSummary): ReactionType | null {
  return summary.viewerReaction === null ? 'like' : null;
}

/** The most used reactions, most first (ties in display order), leaving out unused ones. */
export function topReactions(summary: ReactionSummary, limit = 3): ReactionType[] {
  return REACTION_TYPES.filter((type) => summary.counts[type] > 0)
    .map((type, order) => ({ type, order, count: summary.counts[type] }))
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .slice(0, limit)
    .map(({ type }) => type);
}

export function reactionCountLabel(total: number): string {
  if (total <= 0) return 'No reactions';
  return total === 1 ? '1 reaction' : `${number(total)} reactions`;
}

/** The summary for screen readers: "12 reactions: 8 Like, 3 Love. You reacted with Love." */
export function reactionSummaryLabel(summary: ReactionSummary): string {
  const parts = topReactions(summary, REACTION_TYPES.length).map((type) => `${number(summary.counts[type])} ${REACTION_LABELS[type]}`);
  const counted = parts.length > 0 ? `${reactionCountLabel(summary.total)}: ${parts.join(', ')}.` : `${reactionCountLabel(summary.total)}.`;
  return summary.viewerReaction === null ? counted : `${counted} You reacted with ${REACTION_LABELS[summary.viewerReaction]}.`;
}

export interface ReactionButtonCopy {
  readonly emoji: string;
  readonly label: string;
  /** The person has reacted; the button shows their reaction. */
  readonly selected: boolean;
  readonly hint: string;
}

/** The reaction button: the person's reaction, or Like. A tap toggles; a long press (or Actions) opens the picker. */
export function reactionButton(summary: ReactionSummary): ReactionButtonCopy {
  const reaction = summary.viewerReaction;
  const others = 'Actions offer the other reactions.';
  if (reaction === null) return { emoji: REACTION_EMOJI.like, label: REACTION_LABELS.like, selected: false, hint: `Reacts with Like. ${others}` };
  return { emoji: REACTION_EMOJI[reaction], label: REACTION_LABELS[reaction], selected: true, hint: `Removes your reaction. ${others}` };
}

// Keeping a reaction in step with the server

export interface ReactionSyncState {
  /** What the server last said. */
  readonly confirmed: ReactionSummary;
  /** The person's latest choice. */
  readonly desired: ReactionType | null;
  /** A request is waiting for its answer. */
  readonly sending: boolean;
}

export type ReactionSyncAction =
  | { readonly type: 'choose'; readonly reaction: ReactionType | null }
  /** A request for `reaction` has been sent (see reactionRequest). */
  | { readonly type: 'sending'; readonly reaction: ReactionType | null }
  | { readonly type: 'sent'; readonly summary: ReactionSummary }
  | { readonly type: 'failed' }
  /** The post or comment was loaded again, or changed on another screen. */
  | { readonly type: 'external'; readonly summary: ReactionSummary };

export function initialReactionSync(summary: ReactionSummary): ReactionSyncState {
  return { confirmed: summary, desired: summary.viewerReaction, sending: false };
}

export function reactionSyncReducer(state: ReactionSyncState, action: ReactionSyncAction): ReactionSyncState {
  switch (action.type) {
    case 'choose':
      return state.desired === action.reaction ? state : { ...state, desired: action.reaction };
    case 'sending':
      return state.sending ? state : { ...state, sending: true };
    case 'sent':
      return { ...state, confirmed: action.summary, sending: false };
    case 'failed':
      // Back to what the server last said; the person is told it didn't work.
      return { confirmed: state.confirmed, desired: state.confirmed.viewerReaction, sending: false };
    case 'external':
      // While a request is out, its answer is the fresher one.
      return state.sending ? state : initialReactionSync(action.summary);
  }
}

/** The summary the server sent with the person's latest reaction, and when it arrived. */
export interface ConfirmedReaction {
  readonly summary: ReactionSummary;
  readonly at: number;
}

/**
 * How long after a confirmed reaction a reload can still be one asked for before it: the API's time
 * limit, which a request made earlier can't outlast, plus a margin for its answer to reach the screen.
 */
export const CONFIRMED_REACTION_WINDOW_MS = API_TIMEOUT_MS + 2_000;

/**
 * Whether a summary from a reload was asked for before the person's last confirmed reaction: it
 * disagrees with that reaction and arrives within the window after it. Such a summary would undo
 * the reaction, so it's ignored.
 */
export function predatesConfirmation(summary: ReactionSummary, confirmed: ConfirmedReaction | undefined, now: number): boolean {
  return confirmed !== undefined && now - confirmed.at < CONFIRMED_REACTION_WINDOW_MS && summary.viewerReaction !== confirmed.summary.viewerReaction;
}

/** What to show: the server's summary with the person's latest choice. */
export function shownSummary(state: ReactionSyncState): ReactionSummary {
  return withReaction(state.confirmed, state.desired);
}

/** The request to send now, if any: one at a time, and only when the choice differs from the server's. */
export function reactionRequest(state: ReactionSyncState): { readonly reaction: ReactionType | null } | null {
  if (state.sending || state.desired === state.confirmed.viewerReaction) return null;
  return { reaction: state.desired };
}

// Counts for the "Who reacted" screen, passed as a route parameter

/** "like:8,love:3": the types people used, most used first. */
export function reactionCountsParam(summary: ReactionSummary): string {
  return topReactions(summary, REACTION_TYPES.length)
    .map((type) => `${type}:${summary.counts[type]}`)
    .join(',');
}

/** The types and counts in a route parameter, leaving out anything malformed. */
export function parseReactionCountsParam(param: unknown): { readonly type: ReactionType; readonly count: number }[] {
  if (typeof param !== 'string' || param === '') return [];
  return param.split(',').flatMap((part) => {
    const [type, value] = part.split(':');
    const count = Number(value);
    if (type === undefined || !(REACTION_TYPES as readonly string[]).includes(type) || !Number.isSafeInteger(count) || count <= 0) return [];
    return [{ type: type as ReactionType, count }];
  });
}
