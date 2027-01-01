import type {Poll} from '@beacon/core';
import {plural} from '../../../lib/format';

// Always in numbers: "tomorrow" would read as a calendar day, which "in 1 day" needn't be.
const relative = new Intl.RelativeTimeFormat('en-GB', {numeric: 'always'});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Whether votes are over: closed by hand, or its closing time has passed (before the server says so). */
export function isPollClosed(poll: Pick<Poll, 'closedAt' | 'closesAt'>, now = Date.now()): boolean {
  return poll.closedAt !== null || (poll.closesAt !== null && Date.parse(poll.closesAt) <= now);
}

/** "closes in 5 minutes", "closes in 2 hours", "closes in 1 day", "closes in 3 days". */
export function formatClosesIn(closesAt: string, now = Date.now()): string {
  const left = Date.parse(closesAt) - now;
  if (left < MINUTE) return 'closes in under a minute';
  if (left < HOUR) return `closes ${relative.format(Math.round(left / MINUTE), 'minute')}`;
  if (left < DAY) return `closes ${relative.format(Math.round(left / HOUR), 'hour')}`;
  return `closes ${relative.format(Math.round(left / DAY), 'day')}`;
}

/**
 * "5 votes · closes in 2 days", or "5 votes · closed". A multiple-choice poll counts people,
 * since they can choose more than one answer.
 */
export function pollSummary(poll: Poll, now = Date.now()): string {
  const votes = poll.multipleChoice
    ? `${plural(poll.voterCount, 'person', 'people')} voted`
    : plural(poll.voterCount, 'vote', 'votes');
  if (isPollClosed(poll, now)) return `${votes} · closed`;
  return poll.closesAt ? `${votes} · ${formatClosesIn(poll.closesAt, now)}` : votes;
}

/** An answer's share of the people who voted, as a whole percentage. */
export function votePercent(votes: number, voters: number): number {
  return voters > 0 ? Math.round((votes / voters) * 100) : 0;
}
