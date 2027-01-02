/**
 * The arithmetic of DeploymentChart: clean ticks for its value axis, and its line broken where
 * samples are missing. Pure, so it's tested on its own.
 */

/** What a chart's values are, which decides how its ticks are made clean. */
export type ValueKind = 'bytes' | 'percent' | 'count';

/** A clean step at least `raw`: 1, 2 or 5 times a power of ten. */
export function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  for (const factor of [1, 2, 5, 10]) {
    if (factor * power >= raw) return factor * power;
  }
  return 10 * power;
}

/**
 * Ticks from zero up to the first clean value at or above `max`, about `count` of them (zero
 * included). Bytes are made clean in the binary unit the largest value is shown in (0, 50, 100,
 * 150 MiB, not 0, 52,428,800…); counts never step by less than one; percentages never step by
 * less than 0.1, the one decimal place they're shown with below 10% (steps of 0.02 read "0%, 0%,
 * 0%, 0.1%"), and never go past 100.
 */
export function ticksFor(max: number, kind: ValueKind, count = 4): number[] {
  const top = Math.max(max, 0);
  let unit = 1;
  if (kind === 'bytes') {
    while (top / unit >= 1024) unit *= 1024;
  }
  const scaled = top / unit;
  let step = niceStep(scaled / (count - 1) || 1);
  if (kind === 'count') step = Math.max(1, step);
  if (kind === 'percent') step = Math.max(0.1, step);
  let ticks: number[] = [];
  for (let value = 0; ticks.length === 0 || ticks[ticks.length - 1]! < scaled; value += step) {
    ticks.push(value);
    if (ticks.length > 20) break;
  }
  if (ticks.length === 1) ticks.push(step);
  ticks = ticks.map(value => Math.round(value * unit * 1e6) / 1e6);
  if (kind === 'percent') {
    ticks = ticks.filter(value => value <= 100);
    if (ticks[ticks.length - 1]! < top) ticks.push(100);
  }
  return ticks;
}

/** A point on the chart, in data terms. */
export interface ChartPoint {
  /** Milliseconds since the epoch. */
  time: number;
  value: number | null;
}

/**
 * The runs of consecutive measured points: a point without a value, or a gap of more than one
 * and a half steps (no samples: the server was down), ends a run, so the line doesn't draw
 * across time nobody measured.
 */
export function runs(points: readonly ChartPoint[], stepMs: number): ChartPoint[][] {
  const result: ChartPoint[][] = [];
  let current: ChartPoint[] = [];
  let last: ChartPoint | undefined;
  for (const point of points) {
    const gap = last !== undefined && point.time - last.time > stepMs * 1.5;
    if (point.value === null || gap) {
      if (current.length > 0) result.push(current);
      current = [];
    }
    if (point.value !== null) current.push(point);
    last = point;
  }
  if (current.length > 0) result.push(current);
  return result;
}

/** The index of the point nearest `time`, or -1 without points. */
export function nearest(points: readonly ChartPoint[], time: number): number {
  let best = -1;
  let distance = Infinity;
  points.forEach((point, index) => {
    const d = Math.abs(point.time - time);
    if (point.value !== null && d < distance) {
      best = index;
      distance = d;
    }
  });
  return best;
}
