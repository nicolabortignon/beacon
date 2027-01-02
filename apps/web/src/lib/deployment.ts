import {
  DEFAULT_DEPLOYMENT_RANGE,
  type DeploymentRange,
  type DeploymentStats,
  isDeploymentRange
} from '@beacon/core';
import {keepPreviousData, queryOptions} from '@tanstack/react-query';
import {api, contractData} from './api';

/** How often the page asks again while it's visible (the server samples once a minute). */
export const DEPLOYMENT_POLL_MS = 30_000;

/** What the page says for a figure this server can't read. */
export const NOT_AVAILABLE = 'Not available here';

/** The ranges, as the range control and captions name them. */
export const RANGE_LABELS: Record<DeploymentRange, string> = {
  '1h': '1 hour',
  '24h': '24 hours',
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days'
};

/** The page's address keeps its range: `/admin/deployment?range=7d`. */
export interface DeploymentSearch {
  range?: DeploymentRange;
}

/** The range an address asks for; anything else is the default, left out of the address. */
export function deploymentSearchFrom(search: Record<string, unknown>): DeploymentSearch {
  const range = search.range;
  return isDeploymentRange(range) && range !== DEFAULT_DEPLOYMENT_RANGE ? {range} : {};
}

/** `GET /admin/deployment` for owners and admins. */
export function fetchDeploymentStats(
  range: DeploymentRange,
  signal?: AbortSignal
): Promise<DeploymentStats> {
  return contractData(
    api.GET('/api/v1/admin/deployment', {params: {query: {range}}, signal})
  );
}

/**
 * The page's numbers for `range`, asked for again every 30 seconds while the tab is visible
 * (TanStack Query pauses its interval while the document is hidden, and catches up when it's
 * shown). A new range keeps showing the last one until its answer arrives.
 */
export function deploymentQuery(range: DeploymentRange) {
  return queryOptions({
    queryKey: ['admin', 'deployment', range],
    queryFn: ({signal}) => fetchDeploymentStats(range, signal),
    refetchInterval: DEPLOYMENT_POLL_MS,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData
  });
}

const LOCALE = 'en-GB';
const UNITS = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const;

function number(value: number, fractionDigits: number): string {
  return new Intl.NumberFormat(LOCALE, {maximumFractionDigits: fractionDigits}).format(value);
}

/** Bytes in binary steps: "512 bytes", "152 MiB", "1.5 GiB". One decimal under 10. */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${number(value, 0)} ${value === 1 ? 'byte' : 'bytes'}`;
  return `${number(value, value < 10 ? 1 : 0)} ${UNITS[unit]}`;
}

/** A percentage: "3%", "0.4%", "42%". One decimal under 10. */
export function formatPercent(percent: number): string {
  const value = Math.max(0, percent);
  return `${number(value, value < 10 ? 1 : 0)}%`;
}

/** "1 core", "4 cores", "1.5 cores" */
export function formatCores(cores: number): string {
  return `${number(cores, 1)} ${cores === 1 ? 'core' : 'cores'}`;
}

/** A count: "1,204". */
export function formatCount(count: number): string {
  return number(count, 0);
}

function unitsOf(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}s`}`;
}

/** How long something has run: "3 days, 4 hours", "2 hours, 5 minutes", "7 minutes". */
export function formatUptime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${unitsOf(days, 'day')}, ${unitsOf(hours % 24, 'hour')}`;
  if (hours > 0) return `${unitsOf(hours, 'hour')}, ${unitsOf(minutes % 60, 'minute')}`;
  if (minutes > 0) return unitsOf(minutes, 'minute');
  return 'less than a minute';
}

const clock = new Intl.DateTimeFormat(LOCALE, {hour: '2-digit', minute: '2-digit'});
const clockSeconds = new Intl.DateTimeFormat(LOCALE, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
});
const day = new Intl.DateTimeFormat(LOCALE, {day: 'numeric', month: 'short'});
const dayAndTime = new Intl.DateTimeFormat(LOCALE, {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit'
});

/** "14:05:32", for "Last updated". */
export function formatClock(iso: string | number): string {
  return clockSeconds.format(new Date(iso));
}

/** A chart's tick: the time of day for ranges within a day, the day for longer ones. */
export function formatTick(iso: string, range: DeploymentRange): string {
  const time = new Date(iso);
  return range === '1h' || range === '24h' ? clock.format(time) : day.format(time);
}

/** A point's time in full enough for its range: "2 Jan, 14:05", or "2 Jan" for daily points. */
export function formatPointTime(iso: string, range: DeploymentRange): string {
  return range === '90d' ? day.format(new Date(iso)) : dayAndTime.format(new Date(iso));
}

/** How full something is, for a meter's colour: notice from 75%, negative from 90%. */
export function meterVariant(share: number): 'informative' | 'notice' | 'negative' {
  if (share >= 0.9) return 'negative';
  if (share >= 0.75) return 'notice';
  return 'informative';
}
