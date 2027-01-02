// @vitest-environment jsdom
// Chat images are kept in memory only; the conversation screen empties that memory when it closes,
// or when the reader is removed, once it has shown any.

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { file, photo } from '../../test/chatFixtures';

const images = vi.hoisted(() => ({ clearMemoryCache: vi.fn(async () => true) }));
vi.mock('expo-image', () => ({ Image: images }));

const { showsImages, useChatImageMemory } = await import('./chatImageMemory');

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('showsImages', () => {
  it('is true when any message has an image; files aren’t kept by expo-image', () => {
    expect(showsImages(new Map([['a', [file('m-1')]], ['b', [file('m-2'), photo('m-3')]]]))).toBe(true);
    expect(showsImages(new Map([['a', [file('m-1')]]]))).toBe(false);
    expect(showsImages(new Map())).toBe(false);
  });
});

describe('useChatImageMemory', () => {
  const render = (initialProps: { showing: boolean; removed: boolean }) =>
    renderHook(({ showing, removed }) => useChatImageMemory(showing, removed), { initialProps });

  it('empties the image memory when the screen closes, once it has shown chat images', () => {
    const hook = render({ showing: false, removed: false });
    hook.rerender({ showing: true, removed: false });
    // Still shown a moment ago, though none are now (their messages deleted).
    hook.rerender({ showing: false, removed: false });
    expect(images.clearMemoryCache).not.toHaveBeenCalled();
    hook.unmount();
    expect(images.clearMemoryCache).toHaveBeenCalledOnce();
  });

  it('leaves the memory alone for a conversation that showed none', () => {
    const hook = render({ showing: false, removed: false });
    hook.unmount();
    expect(images.clearMemoryCache).not.toHaveBeenCalled();
  });

  it('empties it at once when the reader is removed, and not again on closing', () => {
    const hook = render({ showing: true, removed: false });
    hook.rerender({ showing: false, removed: true });
    expect(images.clearMemoryCache).toHaveBeenCalledOnce();
    hook.unmount();
    expect(images.clearMemoryCache).toHaveBeenCalledOnce();
  });

  it('shrugs off a cache that can’t be emptied', async () => {
    images.clearMemoryCache.mockRejectedValueOnce(new Error('busy'));
    const hook = render({ showing: true, removed: false });
    expect(() => hook.unmount()).not.toThrow();
    await Promise.resolve();
    expect(images.clearMemoryCache).toHaveBeenCalledOnce();
  });
});
