import { describe, expect, it, vi } from 'vitest';
import { createReduceMotionStore } from './reduceMotion';

/** A stand-in for AccessibilityInfo's Reduce Motion setting. */
function fakeSetting(enabled: boolean) {
  const handlers = new Set<(value: boolean) => void>();
  const setting = {
    isReduceMotionEnabled: vi.fn(async () => enabled),
    addEventListener: vi.fn((_event: 'reduceMotionChanged', handler: (value: boolean) => void) => {
      handlers.add(handler);
      return { remove: () => handlers.delete(handler) };
    }),
  };
  return { setting, change: (value: boolean) => handlers.forEach((handler) => handler(value)), listeners: () => handlers.size };
}

describe('createReduceMotionStore', () => {
  it('listens to the setting once however many images ask, and stops once the last one has gone', () => {
    const { setting, listeners } = fakeSetting(false);
    const store = createReduceMotionStore(setting);
    const stopFirst = store.subscribe(() => undefined);
    const stopSecond = store.subscribe(() => undefined);
    expect(setting.addEventListener).toHaveBeenCalledOnce();
    expect(setting.isReduceMotionEnabled).toHaveBeenCalledOnce();

    stopFirst();
    expect(listeners()).toBe(1);
    stopSecond();
    expect(listeners()).toBe(0);
  });

  it('reads the setting, and tells everyone listening when it changes', async () => {
    const { setting, change } = fakeSetting(true);
    const store = createReduceMotionStore(setting);
    const heard = vi.fn();
    store.subscribe(heard);
    expect(store.get()).toBe(false);

    await vi.waitFor(() => expect(store.get()).toBe(true));
    expect(heard).toHaveBeenCalledOnce();
    change(false);
    expect(store.get()).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('keeps the motion when the setting can’t be read', async () => {
    const store = createReduceMotionStore({
      isReduceMotionEnabled: () => Promise.reject(new Error('unavailable')),
      addEventListener: () => ({ remove: () => undefined }),
    });
    store.subscribe(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.get()).toBe(false);
  });
});
