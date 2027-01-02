/**
 * The Current deployment page (Nunki): what's running, what the server uses and stores, and how
 * much is in Beacon, now and over a range. `GET /admin/deployment`, for owners and admins.
 *
 * deployment.contract.ts checks these against the server's OpenAPI contract (@beacon/api).
 */

/** The spans a series covers, shortest first. */
export const DEPLOYMENT_RANGES = ['1h', '24h', '7d', '30d', '90d'] as const;

/** A series' span: `1h` and `24h` from one-minute samples, the rest from hourly ones. */
export type DeploymentRange = (typeof DEPLOYMENT_RANGES)[number];

/** The range the server answers when none is asked for. */
export const DEFAULT_DEPLOYMENT_RANGE: DeploymentRange = '24h';

/**
 * What the memory and CPU figures cover: the container (the server and its media workers), or
 * the server process alone.
 */
export type DeploymentScope = 'container' | 'process';

/** What's running. */
export interface DeploymentRelease {
  version: string;
  commit: string;
  /** When this server process started. */
  startedAt: string;
  uptimeSeconds: number;
  /** When a server of this version and commit first started here; `null` until recorded. */
  deployedAt: string | null;
}

/** What the server uses; `null` where it can't be read. */
export interface DeploymentServer {
  scope: DeploymentScope;
  memoryUsedBytes: number | null;
  /** `null` without a limit. */
  memoryLimitBytes: number | null;
  machineMemoryBytes: number | null;
  processMemoryBytes: number | null;
  /** A percentage of `cpuCores`. */
  cpuPercent: number | null;
  cpuCores: number | null;
  threads: number | null;
  realtimeConnections: number;
  databaseConnections: number;
}

/** What's stored; `null` where it can't be read. */
export interface DeploymentDisk {
  databaseBytes: number | null;
  /**
   * The sum of the photos' and files' stored sizes, without an image's smaller copies: not the
   * disk they take, since a file stored once for several (sample people's photos) counts for each.
   */
  mediaBytes: number | null;
  mediaFiles: number | null;
  volumeFreeBytes: number | null;
  volumeTotalBytes: number | null;
}

/** How much is in Beacon. Posts and messages are Postgres's estimates. */
export interface DeploymentActivity {
  peopleActive: number | null;
  peopleTotal: number | null;
  groups: number | null;
  posts: number | null;
  messages: number | null;
}

/** One point of a series: averages of what swings, the last value of what accumulates. */
export interface DeploymentPoint {
  /** The start of the time the point covers. */
  at: string;
  memoryUsedBytes: number | null;
  processMemoryBytes: number | null;
  cpuPercent: number | null;
  threads: number | null;
  realtimeConnections: number | null;
  databaseConnections: number | null;
  databaseBytes: number | null;
  mediaBytes: number | null;
  mediaFiles: number | null;
  volumeFreeBytes: number | null;
  volumeTotalBytes: number | null;
  peopleActive: number | null;
  peopleTotal: number | null;
  groups: number | null;
  posts: number | null;
  messages: number | null;
}

/** The numbers over a range, oldest first. */
export interface DeploymentSeries {
  range: DeploymentRange;
  stepSeconds: number;
  from: string;
  to: string;
  points: DeploymentPoint[];
}

/** `GET /admin/deployment`. */
export interface DeploymentStats {
  /** When the current numbers were read (the server shares them for 5 seconds). */
  measuredAt: string;
  release: DeploymentRelease;
  server: DeploymentServer;
  disk: DeploymentDisk;
  activity: DeploymentActivity;
  series: DeploymentSeries;
}

/** Whether `value` is one of the ranges. */
export function isDeploymentRange(value: unknown): value is DeploymentRange {
  return typeof value === 'string' && (DEPLOYMENT_RANGES as readonly string[]).includes(value);
}
