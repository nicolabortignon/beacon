// Polls on posts without React: whether a poll is open, what to show (the choices or the results),
// percentages, the "12 votes · closes in 2 days" line and choosing options. Results are visible to
// everyone who can read the post; people vote while the poll is open and the server allows it. Copy
// is British English. Pure, so it can be unit-tested in Node.

import type { Poll, PollOption } from '@beacon/core';
import { isProblem, type ApiError } from '../api';
import { apiErrorMessage, type ErrorMessage } from '../messages';
import { DAY_MS, HOUR_MS, MINUTE_MS, formatTimeAgo, parseTime } from '../time';

const number = (value: number) => value.toLocaleString('en-GB');

/** Closed by hand, or past its closing time (even before the server says so). */
export function isPollClosed(poll: Pick<Poll, 'closesAt' | 'closedAt'>, now: number): boolean {
  if (poll.closedAt !== null) return true;
  const closes = parseTime(poll.closesAt);
  return closes !== null && closes <= now;
}

/** The person may vote, change or withdraw their vote now. */
export function canChangeVote(poll: Poll, now: number): boolean {
  return poll.viewer.canVote && !isPollClosed(poll, now);
}

export type PollMode = 'vote' | 'results';

/** The choices for someone who can still vote and hasn't; the results for everyone else. */
export function initialPollMode(poll: Poll, now: number): PollMode {
  return canChangeVote(poll, now) && poll.viewerVotes.length === 0 ? 'vote' : 'results';
}

/** What a poll on screen is showing, the options chosen so far, and the votes it started from. */
export interface PollChoiceState {
  readonly mode: PollMode;
  readonly selection: readonly string[];
  /** The person's votes when this started, in a stable order. */
  readonly votes: string;
}

const votesKey = (poll: Pick<Poll, 'viewerVotes'>) => [...poll.viewerVotes].sort().join('\n');

export function initialPollChoice(poll: Poll, now: number): PollChoiceState {
  return { mode: initialPollMode(poll, now), selection: poll.viewerVotes, votes: votesKey(poll) };
}

/**
 * The poll as the server now has it: when the person's votes changed (on another screen, or another
 * device), the poll starts again from them; otherwise nothing changes, so choices being made stay.
 */
export function followPollVotes(state: PollChoiceState, poll: Poll, now: number): PollChoiceState {
  return votesKey(poll) === state.votes ? state : initialPollChoice(poll, now);
}

/**
 * Each option's share, as whole percentages. In a single-choice poll they're shares of the votes and
 * add up to 100 (the largest remainders get the rounding); with several choices each is the share of
 * the people who voted, so together they can pass 100.
 */
export function pollPercentages(poll: Pick<Poll, 'options' | 'multipleChoice' | 'voterCount'>): number[] {
  const { options } = poll;
  if (poll.multipleChoice) {
    return options.map((option) => (poll.voterCount > 0 ? Math.min(100, Math.round((option.voteCount / poll.voterCount) * 100)) : 0));
  }
  const votes = options.reduce((sum, option) => sum + option.voteCount, 0);
  if (votes === 0) return options.map(() => 0);
  const exact = options.map((option) => (option.voteCount / votes) * 100);
  const result = exact.map(Math.floor);
  let left = 100 - result.reduce((sum, value) => sum + value, 0);
  const byRemainder = exact.map((value, index) => ({ index, remainder: value - Math.floor(value) })).sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of byRemainder) {
    if (left <= 0) break;
    result[index] = (result[index] ?? 0) + 1;
    left--;
  }
  return result;
}

/** "12 votes", or with several choices, "12 people voted". */
export function votesLabel(poll: Pick<Poll, 'multipleChoice' | 'voterCount'>): string {
  const count = poll.voterCount;
  if (count <= 0) return 'No votes yet';
  if (poll.multipleChoice) return count === 1 ? '1 person voted' : `${number(count)} people voted`;
  return count === 1 ? '1 vote' : `${number(count)} votes`;
}

const votes = (count: number) => (count === 0 ? 'no votes' : count === 1 ? '1 vote' : `${number(count)} votes`);

/** An option in the results, for screen readers: "Tea: 67%, 2 votes. Your vote." */
export function optionResultLabel(poll: Pick<Poll, 'viewerVotes'>, option: PollOption, percent: number): string {
  const mine = poll.viewerVotes.includes(option.id) ? ' Your vote.' : '';
  return `${option.text}: ${percent}%, ${votes(option.voteCount)}.${mine}`;
}

/** "closes in 2 days", "closed 3 hours ago", or null for a poll that stays open until someone closes it. */
export function closingText(poll: Pick<Poll, 'closesAt' | 'closedAt'>, now: number): string | null {
  const closes = parseTime(poll.closesAt);
  if (isPollClosed(poll, now)) {
    const closed = parseTime(poll.closedAt) ?? closes;
    return closed === null ? 'closed' : `closed ${formatTimeAgo(closed, now)}`;
  }
  if (closes === null) return null;
  const left = closes - now;
  if (left < MINUTE_MS) return 'closes in under a minute';
  if (left < HOUR_MS) {
    const minutes = Math.ceil(left / MINUTE_MS);
    return `closes in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  }
  if (left < DAY_MS) {
    const hours = Math.floor(left / HOUR_MS);
    return `closes in ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  }
  const days = Math.max(1, Math.round(left / DAY_MS));
  return `closes in ${days} ${days === 1 ? 'day' : 'days'}`;
}

/** "12 votes · closes in 2 days". */
export function pollMeta(poll: Poll, now: number): string {
  const closing = closingText(poll, now);
  return closing === null ? votesLabel(poll) : `${votesLabel(poll)} · ${closing}`;
}

/** The choice after pressing an option: one at a time, or toggled when several are allowed (in the poll's order). */
export function toggleOption(poll: Pick<Poll, 'options' | 'multipleChoice'>, selection: readonly string[], optionId: string): string[] {
  if (!poll.multipleChoice) return [optionId];
  const chosen = new Set(selection);
  if (chosen.has(optionId)) chosen.delete(optionId);
  else chosen.add(optionId);
  return poll.options.map((option) => option.id).filter((id) => chosen.has(id));
}

/** A choice that can be sent: at least one option, and not the votes the person already has. */
export function selectionChanged(poll: Pick<Poll, 'viewerVotes'>, selection: readonly string[]): boolean {
  if (selection.length === 0) return false;
  const current = new Set(poll.viewerVotes);
  return selection.length !== current.size || selection.some((id) => !current.has(id));
}

/** Why voting, withdrawing or closing failed. */
export function pollFailure(error: ApiError): ErrorMessage {
  if (isProblem(error, 'poll_closed')) return { title: 'This poll has closed', detail: 'Votes can’t be changed any more.' };
  return apiErrorMessage(error);
}
