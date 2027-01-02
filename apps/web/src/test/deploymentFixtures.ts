import type {DeploymentPoint, DeploymentRange, DeploymentStats} from '@beacon/core';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** A point with every figure unmeasured but the ones given. */
export function point(at: string, figures: Partial<Omit<DeploymentPoint, 'at'>>): DeploymentPoint {
  return {
    at,
    memoryUsedBytes: null,
    processMemoryBytes: null,
    cpuPercent: null,
    threads: null,
    realtimeConnections: null,
    databaseConnections: null,
    databaseBytes: null,
    mediaBytes: null,
    mediaFiles: null,
    volumeFreeBytes: null,
    volumeTotalBytes: null,
    peopleActive: null,
    peopleTotal: null,
    groups: null,
    posts: null,
    messages: null,
    ...figures
  };
}

/** Three ten-minute points on 2 January 2027, the last one at 14:20 UTC. */
export const samplePoints: DeploymentPoint[] = [
  point('2027-01-02T14:00:00Z', {
    memoryUsedBytes: 120 * MIB,
    cpuPercent: 2,
    databaseBytes: 40 * MIB,
    mediaBytes: GIB,
    volumeFreeBytes: 900 * GIB,
    realtimeConnections: 3
  }),
  point('2027-01-02T14:10:00Z', {
    memoryUsedBytes: 180 * MIB,
    cpuPercent: 6,
    databaseBytes: 41 * MIB,
    mediaBytes: GIB,
    volumeFreeBytes: 899 * GIB,
    realtimeConnections: 5
  }),
  point('2027-01-02T14:20:00Z', {
    memoryUsedBytes: 150 * MIB,
    cpuPercent: 3.5,
    databaseBytes: 42 * MIB,
    mediaBytes: 1.5 * GIB,
    volumeFreeBytes: 898 * GIB,
    realtimeConnections: 4
  })
];

/** The page's numbers: a container with no memory limit on an 8 GiB machine with 4 cores. */
export function deploymentStats(
  range: DeploymentRange = '24h',
  overrides: Partial<DeploymentStats> = {}
): DeploymentStats {
  return {
    measuredAt: '2027-01-02T14:25:03Z',
    release: {
      version: '0.0.51',
      commit: 'abc1234def5678',
      startedAt: '2027-01-02T11:00:00Z',
      uptimeSeconds: 3 * 3600 + 25 * 60,
      deployedAt: '2027-01-02T09:00:00Z'
    },
    server: {
      scope: 'container',
      memoryUsedBytes: 152 * MIB,
      memoryLimitBytes: null,
      machineMemoryBytes: 8 * GIB,
      processMemoryBytes: 96 * MIB,
      cpuPercent: 3.5,
      cpuCores: 4,
      threads: 24,
      realtimeConnections: 12,
      databaseConnections: 5
    },
    disk: {
      databaseBytes: 48 * MIB,
      mediaBytes: 1.5 * GIB,
      mediaFiles: 312,
      volumeFreeBytes: 898 * GIB,
      volumeTotalBytes: 1024 * GIB
    },
    activity: {peopleActive: 42, peopleTotal: 45, groups: 12, posts: 1204, messages: 5600},
    series: {
      range,
      stepSeconds: 600,
      from: '2027-01-01T14:25:03Z',
      to: '2027-01-02T14:25:03Z',
      points: samplePoints
    },
    ...overrides
  };
}

/** What a server that can read nothing about its host answers. */
export function unreadableStats(): DeploymentStats {
  const stats = deploymentStats();
  return {
    ...stats,
    release: {...stats.release, deployedAt: null},
    server: {
      ...stats.server,
      scope: 'process',
      memoryUsedBytes: null,
      memoryLimitBytes: null,
      machineMemoryBytes: null,
      processMemoryBytes: null,
      cpuPercent: null,
      cpuCores: null,
      threads: null
    },
    disk: {...stats.disk, volumeFreeBytes: null, volumeTotalBytes: null},
    series: {...stats.series, points: []}
  };
}
