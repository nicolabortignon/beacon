// @vitest-environment jsdom
// When the session provider clears people's media from the device: leftovers are swept at launch,
// and everything goes whenever the app is signed out (signing out, a rejected token, another server).

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => ({ sweepMediaFiles: vi.fn(), deleteMediaFiles: vi.fn() }));
vi.mock('./caches', () => files);

const images = vi.hoisted(() => ({ clearDiskCache: vi.fn(async () => true), clearMemoryCache: vi.fn(async () => true) }));
vi.mock('expo-image', () => ({ Image: images }));

const { clearMediaCaches, useMediaCaches } = await import('./useMediaCaches');

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('useMediaCaches', () => {
  it('sweeps what a crash left behind once, at launch', () => {
    const hook = renderHook(({ signedOut }) => useMediaCaches(signedOut), { initialProps: { signedOut: false } });
    hook.rerender({ signedOut: false });
    expect(files.sweepMediaFiles).toHaveBeenCalledOnce();
    expect(files.deleteMediaFiles).not.toHaveBeenCalled();
    expect(images.clearDiskCache).not.toHaveBeenCalled();
  });

  it('clears downloads, upload copies and cached images each time the app is signed out', () => {
    const hook = renderHook(({ signedOut }) => useMediaCaches(signedOut), { initialProps: { signedOut: false } });
    hook.rerender({ signedOut: true });
    expect(files.deleteMediaFiles).toHaveBeenCalledOnce();
    expect(images.clearDiskCache).toHaveBeenCalledOnce();
    expect(images.clearMemoryCache).toHaveBeenCalledOnce();

    hook.rerender({ signedOut: false });
    hook.rerender({ signedOut: true });
    expect(files.deleteMediaFiles).toHaveBeenCalledTimes(2);
    expect(images.clearDiskCache).toHaveBeenCalledTimes(2);
  });
});

describe('clearMediaCaches', () => {
  it('still deletes the files when the image cache can’t be cleared', async () => {
    images.clearDiskCache.mockRejectedValueOnce(new Error('busy'));
    await expect(clearMediaCaches()).resolves.toBeUndefined();
    expect(files.deleteMediaFiles).toHaveBeenCalledOnce();
    expect(images.clearMemoryCache).toHaveBeenCalledOnce();
  });
});
