/**
 * DeploymentChart: one figure of the Current deployment page over time, as a small line chart.
 *
 * 1. **The S2 gap.** S2 1.9.0 has no chart, sparkline or plot. `Meter` and `ProgressBar` show one
 *    value against a range, with no time; `TableView` lists the points (the page's table view is
 *    this chart's full alternative) but shows no trend.
 * 2. **What it composes.** A `figure` with its caption and a summary line (latest, lowest,
 *    highest) as real text, an SVG drawn with the style macro, and an HTML tooltip. It follows
 *    the `dataviz` method: one series (so no legend), a 2px line with a 10% wash beneath it,
 *    hairline solid grid lines at clean ticks from zero, the time along the bottom, a crosshair
 *    that snaps to the nearest point.
 * 3. **Its tokens.** The series in `blue-900` (checked for 3:1 on `layer-2`, white and gray-25,
 *    in light and dark), its wash `blue-900/10`, the grid `gray-200`, the crosshair `gray-500`,
 *    axis text in Beacon's meta font (Geist Mono 12px) in `gray-700`, the tooltip on `elevated`
 *    with `body` text, the focused point ringed in `gray-25` (the surface).
 * 4. **Its behaviour.** One tab stop, a React Aria `Group` (`role="group"`, "chart", described
 *    by its summary and a hint), with S2's focus ring. Arrow keys move through the points (the
 *    first press starts at the latest), Home and End go to the first and last, Escape hides the
 *    tooltip; each point is read out through a polite live region ("14:05: 152 MiB"). The pointer
 *    shows the same tooltip on hover. The SVG is hidden from screen readers: the summary, the
 *    live region and the table view carry everything it shows.
 * 5. **Its exit.** An S2 chart component. If another feature needs charts before then, Aston
 *    promotes this to `apps/web/src/ui/`.
 */
import type {DeploymentRange} from '@beacon/core';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {Group, VisuallyHidden} from 'react-aria-components';
import {formatPointTime, formatTick, RANGE_LABELS} from '../lib/deployment';
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {type ChartPoint, nearest, runs, ticksFor, type ValueKind} from './chartScale';

export interface DeploymentChartProps {
  /** What's plotted, as the caption says it: "Memory used". */
  title: string;
  range: DeploymentRange;
  /** The range's start and end. */
  from: string;
  to: string;
  stepSeconds: number;
  points: readonly {at: string; value: number | null}[];
  kind: ValueKind;
  /** A value as the page writes it: "152 MiB". */
  format: (value: number) => string;
}

const HEIGHT = 160;
const AXIS_BAND = 24;
const GUTTER = 56;
const TOP = 8;
/** Before the first measurement of the width (and where ResizeObserver doesn't exist). */
const DEFAULT_WIDTH = 480;

const figure = style({display: 'flex', flexDirection: 'column', gap: 8, margin: 0, minWidth: 0});
const caption = style({font: 'title-sm', color: 'title'});
const summary = style({...metaFont(), color: 'gray-700', margin: 0});
const plot = style({...focusRing(), position: 'relative', borderRadius: 'default'});
const svg = style({display: 'block', overflow: 'visible'});
const grid = style({stroke: 'gray-200', strokeWidth: 1});
const line = style({stroke: 'blue-900', strokeWidth: 2, fill: 'none'});
const wash = style({fill: 'blue-900/10', stroke: 'none'});
const crosshair = style({stroke: 'gray-500', strokeWidth: 1});
const dot = style({fill: 'blue-900', stroke: 'gray-25', strokeWidth: 2});
const axisText = style({...metaFont(), color: 'gray-700', fill: 'currentColor'});
const tooltip = style({
  position: 'absolute',
  top: 0,
  pointerEvents: 'none',
  backgroundColor: 'elevated',
  boxShadow: 'elevated',
  borderRadius: 'default',
  paddingX: 8,
  paddingY: 4,
  display: 'flex',
  flexDirection: 'column',
  whiteSpace: 'nowrap'
});
const tooltipValue = style({font: 'ui', fontWeight: 'bold', color: 'body'});
const tooltipTime = style({...metaFont(), color: 'gray-700'});
const empty = style({
  ...metaFont(),
  color: 'gray-700',
  // The plot's height and its time axis (HEIGHT + TOP + AXIS_BAND).
  height: 192,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderStyle: 'solid',
  borderWidth: 1,
  borderColor: 'gray-200',
  borderRadius: 'default'
});

/** The element's width, followed as it changes. */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const measured = Math.round(entry?.contentRect.width ?? 0);
      if (measured > 0) setWidth(measured);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export function DeploymentChart({
  title,
  range,
  from,
  to,
  stepSeconds,
  points: raw,
  kind,
  format
}: DeploymentChartProps) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const [active, setActive] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const points: ChartPoint[] = useMemo(
    () => raw.map(point => ({time: new Date(point.at).getTime(), value: point.value})),
    [raw]
  );
  const measured = points.filter(point => point.value !== null) as {time: number; value: number}[];
  const values = measured.map(point => point.value);
  const rangeLabel = RANGE_LABELS[range].toLowerCase();

  if (measured.length === 0) {
    return (
      <figure className={figure} aria-labelledby={`${id}-caption`}>
        <figcaption id={`${id}-caption`} className={caption}>
          {title}
        </figcaption>
        <p className={summary}>Not measured in the last {rangeLabel}</p>
        <div className={empty} aria-hidden>
          No data
        </div>
      </figure>
    );
  }

  const latest = measured[measured.length - 1]!.value;
  const low = Math.min(...values);
  const high = Math.max(...values);
  const ticks = ticksFor(high, kind);
  const top = ticks[ticks.length - 1] || 1;
  const start = new Date(from).getTime();
  const end = Math.max(new Date(to).getTime(), start + 1);
  const plotWidth = Math.max(width - GUTTER, 40);
  const x = (time: number) => GUTTER + ((time - start) / (end - start)) * plotWidth;
  const y = (value: number) => TOP + HEIGHT - (Math.min(value, top) / top) * HEIGHT;
  const baseline = y(0);

  const segments = runs(points, stepSeconds * 1000);
  const linePaths = segments.map(run =>
    run.map((point, i) => `${i === 0 ? 'M' : 'L'}${x(point.time)},${y(point.value!)}`).join('')
  );
  const washPaths = segments.map(run => {
    const first = run[0]!;
    const last = run[run.length - 1]!;
    const along = run.map(point => `L${x(point.time)},${y(point.value!)}`).join('');
    return `M${x(first.time)},${baseline}${along}L${x(last.time)},${baseline}Z`;
  });
  const xTicks = [start, start + (end - start) / 2, end];

  const activePoint = active === null ? undefined : points[active];
  const readOut = (point: ChartPoint) =>
    `${formatPointTime(new Date(point.time).toISOString(), range)}: ${format(point.value ?? 0)}`;

  const move = (index: number) => {
    const point = points[index];
    if (!point || point.value === null) return;
    setActive(index);
    setAnnouncement(readOut(point));
  };

  /** The measured point `by` places from the active one (or from the end). */
  const step = (by: number) => {
    const indexes = points.flatMap((point, i) => (point.value === null ? [] : [i]));
    const at = active === null ? indexes.length - 1 : indexes.indexOf(active);
    const next = indexes[Math.min(Math.max(at + by, 0), indexes.length - 1)];
    if (next !== undefined) move(next);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const keys: Record<string, () => void> = {
      ArrowLeft: () => step(-1),
      ArrowDown: () => step(-1),
      ArrowRight: () => step(1),
      ArrowUp: () => step(1),
      Home: () => step(-points.length),
      End: () => step(points.length),
      Escape: () => setActive(null)
    };
    const action = keys[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const time = start + ((event.clientX - box.left - GUTTER) / plotWidth) * (end - start);
    const index = nearest(points, time);
    if (index >= 0) setActive(index);
  };

  const tipLeft = activePoint ? Math.min(Math.max(x(activePoint.time) - 60, 0), width - 120) : 0;

  return (
    <figure className={figure} aria-labelledby={`${id}-caption`}>
      <figcaption id={`${id}-caption`} className={caption}>
        {title}
      </figcaption>
      <p id={`${id}-summary`} className={summary}>
        Latest {format(latest)} · lowest {format(low)} · highest {format(high)}
      </p>
      <Group
        ref={ref}
        aria-roledescription="chart"
        aria-label={`${title}, last ${rangeLabel}`}
        aria-describedby={`${id}-summary ${id}-hint`}
        tabIndex={0}
        className={renderProps => plot(renderProps)}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setActive(null)}>
        <svg
          className={svg}
          width={width}
          height={TOP + HEIGHT + AXIS_BAND}
          aria-hidden
          focusable="false">
          {ticks.map(tick => (
            <g key={tick}>
              <line
                className={grid}
                x1={GUTTER}
                x2={GUTTER + plotWidth}
                y1={y(tick)}
                y2={y(tick)}
              />
              <text className={axisText} x={GUTTER - 8} y={y(tick)} dy="0.32em" textAnchor="end">
                {format(tick)}
              </text>
            </g>
          ))}
          {xTicks.map((time, i) => (
            <text
              key={time}
              className={axisText}
              x={x(time)}
              y={TOP + HEIGHT + 18}
              textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}>
              {formatTick(new Date(time).toISOString(), range)}
            </text>
          ))}
          {washPaths.map(path => (
            <path key={`w${path}`} className={wash} d={path} />
          ))}
          {linePaths.map(path => (
            <path
              key={`l${path}`}
              className={line}
              d={path}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {segments
            .filter(run => run.length === 1)
            .map(([point]) => (
              <circle
                key={point!.time}
                className={dot}
                cx={x(point!.time)}
                cy={y(point!.value!)}
                r={3}
              />
            ))}
          {activePoint && activePoint.value !== null && (
            <g>
              <line
                className={crosshair}
                x1={x(activePoint.time)}
                x2={x(activePoint.time)}
                y1={TOP}
                y2={baseline}
              />
              <circle className={dot} cx={x(activePoint.time)} cy={y(activePoint.value)} r={4} />
            </g>
          )}
        </svg>
        {activePoint && activePoint.value !== null && (
          // Where the pointer or the focused point is, known only while it moves: the one inline
          // style.
          <div className={tooltip} style={{left: tipLeft}} aria-hidden>
            <span className={tooltipValue}>{format(activePoint.value)}</span>
            <span className={tooltipTime}>
              {formatPointTime(new Date(activePoint.time).toISOString(), range)}
            </span>
          </div>
        )}
      </Group>
      <VisuallyHidden>
        <span id={`${id}-hint`}>Use the arrow keys to read each point.</span>
        <span aria-live="polite">{announcement}</span>
      </VisuallyHidden>
    </figure>
  );
}
