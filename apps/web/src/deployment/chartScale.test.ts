import {describe, expect, it} from 'vitest';
import {formatPercent} from '../lib/deployment';
import {nearest, niceStep, runs, ticksFor} from './chartScale';

const MIB = 1024 * 1024;

describe('ticks', () => {
  it('steps by 1, 2 or 5 times a power of ten', () => {
    expect([0.3, 1, 1.5, 3, 7, 12, 60, 450].map(niceStep)).toEqual([
      0.5, 1, 2, 5, 10, 20, 100, 500
    ]);
    expect(niceStep(0)).toBe(1);
  });

  it('makes bytes clean in the unit they’re shown in', () => {
    expect(ticksFor(180 * MIB, 'bytes').map(tick => tick / MIB)).toEqual([0, 100, 200]);
    expect(ticksFor(1.6 * 1024 * MIB, 'bytes').map(tick => tick / (1024 * MIB))).toEqual([
      0, 1, 2
    ]);
  });

  it('never steps counts by less than one, nor percentages past 100', () => {
    expect(ticksFor(0, 'count')).toEqual([0, 1]);
    expect(ticksFor(3, 'count')).toEqual([0, 1, 2, 3]);
    expect(ticksFor(12, 'count')).toEqual([0, 5, 10, 15]);
    expect(ticksFor(97, 'percent')).toEqual([0, 50, 100]);
    expect(ticksFor(3.2, 'percent')).toEqual([0, 2, 4]);
  });

  it('never steps percentages by less than 0.1, so each tick reads differently', () => {
    // Shown to one decimal place below 10%: 0.02 steps read "0.1%, 0%, 0%, 0%".
    expect(ticksFor(0.06, 'percent')).toEqual([0, 0.1]);
    expect(ticksFor(0.25, 'percent')).toEqual([0, 0.1, 0.2, 0.3]);
    expect(ticksFor(0, 'percent')).toEqual([0, 1]);
    for (const high of [0.004, 0.06, 0.25, 0.9, 3.2, 14, 97]) {
      const labels = ticksFor(high, 'percent').map(formatPercent);
      expect(new Set(labels).size).toBe(labels.length);
    }
  });
});

describe('runs', () => {
  const minute = 60_000;

  it('breaks the line at missing values and at gaps in the samples', () => {
    const points = [
      {time: 0, value: 1},
      {time: minute, value: 2},
      {time: 2 * minute, value: null},
      {time: 3 * minute, value: 3},
      {time: 4 * minute, value: 4},
      // The server was down for four minutes.
      {time: 9 * minute, value: 5}
    ];
    expect(runs(points, minute).map(run => run.map(point => point.value))).toEqual([
      [1, 2],
      [3, 4],
      [5]
    ]);
  });

  it('finds the measured point nearest a time', () => {
    const points = [
      {time: 0, value: 1},
      {time: 100, value: null},
      {time: 200, value: 3}
    ];
    expect(nearest(points, 90)).toBe(0);
    expect(nearest(points, 160)).toBe(2);
    expect(nearest([], 10)).toBe(-1);
  });
});
