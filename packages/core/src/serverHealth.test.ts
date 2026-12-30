import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkServer, parseServerHealth, type FetchLike } from './serverHealth';

const health = {
  status: 'ok',
  name: 'Beacon',
  version: '0.0.1',
  commit: 'abc1234',
  startedAt: '2026-12-30T10:00:00Z',
};

const respond = (status: number, body: () => Promise<unknown>): FetchLike => async () => ({
  ok: status >= 200 && status < 300,
  status,
  json: body,
});

describe('parseServerHealth', () => {
  it('accepts the Beacon health payload', () => {
    expect(parseServerHealth(health)).toEqual(health);
  });

  it('rejects payloads from other servers', () => {
    expect(parseServerHealth({ ...health, name: 'Something else' })).toBeNull();
    expect(parseServerHealth({ ...health, status: 'down' })).toBeNull();
    expect(parseServerHealth({ ...health, version: '' })).toBeNull();
    expect(parseServerHealth({ status: 'ok' })).toBeNull();
    expect(parseServerHealth('ok')).toBeNull();
    expect(parseServerHealth(null)).toBeNull();
  });
});

describe('checkServer', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('requests /api/health and returns the server details', async () => {
    const fetch = vi.fn(respond(200, async () => health));
    const result = await checkServer('https://beacon.example.com', { fetch });
    expect(result).toEqual({ ok: true, health });
    expect(fetch).toHaveBeenCalledWith(
      'https://beacon.example.com/api/health',
      expect.objectContaining({ headers: { Accept: 'application/json' } }),
    );
  });

  it('reports a server that answers with something other than Beacon health', async () => {
    expect(await checkServer('https://example.com', { fetch: respond(200, async () => ({ hello: 'world' })) })).toEqual({
      ok: false,
      error: { kind: 'not-beacon', status: 200 },
    });
  });

  it('reports a response that is not JSON', async () => {
    const notJson = respond(200, async () => {
      throw new SyntaxError('Unexpected token <');
    });
    expect(await checkServer('https://example.com', { fetch: notJson })).toEqual({
      ok: false,
      error: { kind: 'not-beacon', status: 200 },
    });
  });

  it('reports a missing health endpoint', async () => {
    expect(await checkServer('https://example.com', { fetch: respond(404, async () => ({})) })).toEqual({
      ok: false,
      error: { kind: 'not-beacon', status: 404 },
    });
  });

  it('reports server errors as unavailable', async () => {
    expect(await checkServer('https://beacon.example.com', { fetch: respond(503, async () => ({})) })).toEqual({
      ok: false,
      error: { kind: 'unavailable', status: 503 },
    });
  });

  it('reports network failures as unreachable', async () => {
    const offline: FetchLike = async () => {
      throw new TypeError('Network request failed');
    };
    expect(await checkServer('https://beacon.example.com', { fetch: offline })).toEqual({
      ok: false,
      error: { kind: 'unreachable' },
    });
  });

  it('gives up after 10 seconds by default', async () => {
    vi.useFakeTimers();
    // A server that never answers; the request ends only when it is aborted.
    const hanging: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    let settled = false;
    const pending = checkServer('https://beacon.example.com', { fetch: hanging }).finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: false, error: { kind: 'timeout' } });
  });
});
