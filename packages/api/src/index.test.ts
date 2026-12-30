import {afterEach, describe, expect, it, vi} from 'vitest';
import {createApiClient, type Health} from './index';

const health: Health = {
  status: 'ok',
  name: 'Beacon',
  version: '0.0.1',
  commit: '0123456789abcdef0123456789abcdef01234567',
  startedAt: '2026-12-30T12:00:00Z'
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createApiClient', () => {
  it('requests /api/health from the server origin and returns the parsed body', async () => {
    const fetch = vi.fn(async (_request: Request) => Response.json(health));
    const api = createApiClient({baseUrl: 'https://beacon.example.test/', fetch});

    const {data, error} = await api.GET('/api/health');

    expect(error).toBeUndefined();
    expect(data).toEqual(health);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[0].url).toBe('https://beacon.example.test/api/health');
  });

  it('looks up the global fetch when a request is made, not when the client is created', async () => {
    const api = createApiClient({baseUrl: 'https://beacon.example.test'});
    const fetch = vi.fn(async (_request: Request) => Response.json({status: 'ready'}));
    vi.stubGlobal('fetch', fetch);

    const {data} = await api.GET('/api/ready');

    expect(data).toEqual({status: 'ready'});
    expect(fetch).toHaveBeenCalledOnce();
  });
});
