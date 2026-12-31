import type { ServerCheckResult } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { connectToServer, type ConnectDependencies } from './connectFlow';
import { serverCheckErrorMessage } from './messages';
import { addressForEditing } from './serverAddress';

const health = { status: 'ok', name: 'Beacon', version: '0.0.1', commit: 'abc1234', startedAt: '2026-12-30T10:00:00Z' } as const;
const reachable: ServerCheckResult = { ok: true, health };

function deps(overrides: Partial<ConnectDependencies> = {}) {
  return {
    check: vi.fn(async (): Promise<ServerCheckResult> => reachable),
    save: vi.fn(async () => {}),
    isCurrent: () => true,
    ...overrides,
  };
}

describe('connectToServer', () => {
  it('checks the normalised address, saves it with the server version and reports success', async () => {
    const d = deps();
    const outcome = await connectToServer('  Beacon.Example.com/feed ', d);
    expect(d.check).toHaveBeenCalledWith('https://beacon.example.com');
    expect(d.save).toHaveBeenCalledWith({ url: 'https://beacon.example.com', version: '0.0.1' });
    expect(outcome).toEqual({ kind: 'connected', url: 'https://beacon.example.com', health });
  });

  it('keeps http:// when a saved NAS address is resubmitted from the prefilled field', async () => {
    const d = deps();
    await connectToServer(addressForEditing('http://192.168.1.103:8100'), d);
    expect(d.check).toHaveBeenCalledWith('http://192.168.1.103:8100');
  });

  it('explains an invalid address without contacting anything', async () => {
    const d = deps();
    const outcome = await connectToServer('ftp://beacon.example.com', d);
    expect(outcome).toMatchObject({ kind: 'error' });
    expect(d.check).not.toHaveBeenCalled();
  });

  it('explains a failed check and saves nothing', async () => {
    const d = deps({ check: vi.fn(async (): Promise<ServerCheckResult> => ({ ok: false, error: { kind: 'not-beacon', status: 404 } })) });
    const outcome = await connectToServer('example.com', d);
    expect(outcome).toEqual({ kind: 'error', message: serverCheckErrorMessage({ kind: 'not-beacon', status: 404 }) });
    expect(d.save).not.toHaveBeenCalled();
  });

  it('ignores a check that finishes after the attempt was abandoned (e.g. the screen was closed)', async () => {
    let current = true;
    const d = deps({
      check: vi.fn(async (): Promise<ServerCheckResult> => {
        current = false; // the user swiped back while the request was in flight
        return reachable;
      }),
      isCurrent: () => current,
    });
    expect(await connectToServer('beacon.example.com', d)).toEqual({ kind: 'stale' });
    expect(d.save).not.toHaveBeenCalled();
  });

  it('reports an attempt abandoned while the address was being saved as stale, so the screen does not continue', async () => {
    let current = true;
    const d = deps({
      save: vi.fn(async () => {
        current = false; // the user left the screen while the address was being stored
      }),
      isCurrent: () => current,
    });
    expect(await connectToServer('beacon.example.com', d)).toEqual({ kind: 'stale' });
    expect(d.save).toHaveBeenCalledTimes(1);
  });

  it('does not report errors for an abandoned attempt', async () => {
    const d = deps({
      check: vi.fn(async (): Promise<ServerCheckResult> => ({ ok: false, error: { kind: 'timeout' } })),
      isCurrent: () => false,
    });
    expect(await connectToServer('beacon.example.com', d)).toEqual({ kind: 'stale' });
  });

  it('explains when the address cannot be stored on the device', async () => {
    const d = deps({ save: vi.fn(async () => Promise.reject(new Error('keychain unavailable'))) });
    expect(await connectToServer('beacon.example.com', d)).toMatchObject({ kind: 'error' });
  });
});
