import {describe, expect, it} from 'vitest';
import {pollFixture, pollOptionsFixture} from '../../../test/engagementFixtures';
import {formatClosesIn, isPollClosed, pollSummary, votePercent} from './pollFormat';

const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const inMinutes = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

describe('poll formatting', () => {
  it('knows a poll is closed once it was closed by hand or its time has passed', () => {
    expect(isPollClosed(pollFixture(), NOW)).toBe(false);
    expect(isPollClosed(pollFixture({closesAt: inMinutes(1)}), NOW)).toBe(false);
    expect(isPollClosed(pollFixture({closesAt: inMinutes(0)}), NOW)).toBe(true);
    expect(isPollClosed(pollFixture({closedAt: inMinutes(-5)}), NOW)).toBe(true);
  });

  it('says when a poll closes, roughly', () => {
    expect(formatClosesIn(inMinutes(0.5), NOW)).toBe('closes in under a minute');
    expect(formatClosesIn(inMinutes(5), NOW)).toBe('closes in 5 minutes');
    expect(formatClosesIn(inMinutes(90), NOW)).toBe('closes in 2 hours');
    expect(formatClosesIn(inMinutes(26 * 60), NOW)).toBe('closes in 1 day');
    expect(formatClosesIn(inMinutes(2 * 24 * 60 + 60), NOW)).toBe('closes in 2 days');
    expect(formatClosesIn(inMinutes(90 * 24 * 60), NOW)).toBe('closes in 90 days');
  });

  it('sums a poll up: its votes and when it closes', () => {
    expect(pollSummary(pollFixture({options: pollOptionsFixture([1, 0])}), NOW)).toBe('1 vote');
    expect(
      pollSummary(
        pollFixture({options: pollOptionsFixture([3, 2]), closesAt: inMinutes(2 * 24 * 60 + 60)}),
        NOW
      )
    ).toBe('5 votes · closes in 2 days');
    expect(
      pollSummary(pollFixture({options: pollOptionsFixture([0, 0]), closedAt: inMinutes(-1)}), NOW)
    ).toBe('0 votes · Closed');
    // People choose more than one answer, so it counts them.
    expect(
      pollSummary(
        pollFixture({multipleChoice: true, options: pollOptionsFixture([2, 2]), voterCount: 3}),
        NOW
      )
    ).toBe('3 people voted');
    expect(
      pollSummary(
        pollFixture({multipleChoice: true, options: pollOptionsFixture([1, 0]), voterCount: 1}),
        NOW
      )
    ).toBe('1 person voted');
  });

  it('works out each answer’s share of the people who voted', () => {
    expect(votePercent(1, 3)).toBe(33);
    expect(votePercent(2, 3)).toBe(67);
    expect(votePercent(0, 0)).toBe(0);
  });
});
