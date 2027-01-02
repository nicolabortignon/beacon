import {QueryObserver, focusManager} from '@tanstack/react-query';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {deploymentStats} from '../test/deploymentFixtures';
import {json} from '../test/mockApi';
import {
  DEPLOYMENT_POLL_MS,
  deploymentQuery,
  deploymentSearchFrom,
  fetchDeploymentStats,
  formatBytes,
  formatCores,
  formatCount,
  formatPercent,
  formatUptime,
  meterVariant
} from './deployment';
import {createQueryClient} from './queryClient';

/** Answers every request with the page's numbers, and keeps the requests. */
function answer() {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init));
      return json(deploymentStats());
    })
  );
  return requests;
}

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
});

describe('formatting', () => {
  it('writes bytes in binary steps, with a decimal under 10', () => {
    expect(formatBytes(0)).toBe('0 bytes');
    expect(formatBytes(1)).toBe('1 byte');
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(1536)).toBe('1.5 KiB');
    expect(formatBytes(152 * 1024 * 1024)).toBe('152 MiB');
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.5 GiB');
    expect(formatBytes(1024 ** 4)).toBe('1 TiB');
  });

  it('writes percentages, cores and counts', () => {
    expect(formatPercent(3.46)).toBe('3.5%');
    expect(formatPercent(42.4)).toBe('42%');
    expect(formatPercent(0)).toBe('0%');
    expect(formatCores(1)).toBe('1 core');
    expect(formatCores(4)).toBe('4 cores');
    expect(formatCores(1.5)).toBe('1.5 cores');
    expect(formatCount(12345)).toBe('12,345');
  });

  it('says how long something has run in its two largest units', () => {
    expect(formatUptime(20)).toBe('less than a minute');
    expect(formatUptime(7 * 60 + 5)).toBe('7 minutes');
    expect(formatUptime(3600 + 60)).toBe('1 hour, 1 minute');
    expect(formatUptime(3 * 86_400 + 4 * 3600 + 59)).toBe('3 days, 4 hours');
  });

  it('colours meters by how full they are', () => {
    expect(meterVariant(0.5)).toBe('informative');
    expect(meterVariant(0.75)).toBe('notice');
    expect(meterVariant(0.95)).toBe('negative');
  });
});

describe('the address', () => {
  it('keeps a range other than the default, and nothing else', () => {
    expect(deploymentSearchFrom({range: '7d'})).toEqual({range: '7d'});
    expect(deploymentSearchFrom({range: '24h'})).toEqual({});
    expect(deploymentSearchFrom({range: '2w', other: 1})).toEqual({});
    expect(deploymentSearchFrom({})).toEqual({});
  });
});

describe('deploymentQuery', () => {
  it('asks for the range', async () => {
    const requests = answer();

    expect(await fetchDeploymentStats('7d')).toEqual(deploymentStats());

    const url = new URL(requests[0]?.url ?? '');
    expect(requests[0]?.method).toBe('GET');
    expect(url.pathname).toBe('/api/v1/admin/deployment');
    expect(url.searchParams.get('range')).toBe('7d');
  });

  it('asks again every 30 seconds, and not while the page is hidden', async () => {
    vi.useFakeTimers();
    const requests = answer();
    const client = createQueryClient({maxRetries: 0});
    // Mounted, as the app's provider mounts it, so it hears the page being shown again.
    client.mount();
    const observer = new QueryObserver(client, deploymentQuery('1h'));
    const unsubscribe = observer.subscribe(() => {});
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(DEPLOYMENT_POLL_MS);
      expect(requests).toHaveLength(2);

      focusManager.setFocused(false);
      await vi.advanceTimersByTimeAsync(5 * DEPLOYMENT_POLL_MS);
      expect(requests).toHaveLength(2);

      // Shown again: it catches up at once, then goes on every 30 seconds.
      focusManager.setFocused(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(DEPLOYMENT_POLL_MS);
      expect(requests).toHaveLength(4);
    } finally {
      unsubscribe();
      client.unmount();
    }
  });
});
