// @vitest-environment jsdom
// The theme hook (Menkent) against an in-memory cache, and stand-in reads and saves of
// /me/preferences that each test answers when it chooses: the cached theme at launch, the server's
// once it's read (and read again), a change shown and cached at once, confirmed by the save's answer,
// and put back, with an alert, when its save fails.

import type { Preferences } from '@beacon/core';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiError, ApiResult } from './api';
import type { KeyValueStore } from './storedSession';
import { THEME_PREFERENCE_KEY, type ThemePreference } from './themePreference';
import { ThemePreferenceProvider, useThemePreference, useThemePreferenceState, type ThemePreferenceOptions } from './useThemePreference';

const native = vi.hoisted(() => ({
  setColorScheme: vi.fn(),
  showFailure: vi.fn(),
  useSession: vi.fn(),
  getPreferences: vi.fn(),
  updatePreferences: vi.fn(),
}));
const memory = vi.hoisted(() => new Map<string, string>());

vi.mock('react-native', () => ({ Appearance: { setColorScheme: native.setColorScheme } }));
vi.mock('./feedback', () => ({ showFailure: native.showFailure }));
vi.mock('./session', () => ({ useSession: native.useSession }));
vi.mock('./accountsApi', () => ({ getPreferences: native.getPreferences, updatePreferences: native.updatePreferences }));
vi.mock('./secureStore', () => ({
  secureStore: {
    getItem: async (key: string) => memory.get(key) ?? null,
    setItem: async (key: string, value: string) => void memory.set(key, value),
    deleteItem: async (key: string) => void memory.delete(key),
  },
}));

const networkError: ApiError = { kind: 'network' };
const serverError: ApiError = { kind: 'http', status: 503, code: null, title: null, detail: null, fieldErrors: [], retryAfterSeconds: 30 };
const preferences = (theme: ThemePreference): ApiResult<Preferences> => ({
  ok: true,
  data: { theme, sharePresence: true, shareReadReceipts: true },
});

/** A cache in memory; `cached()` is what it holds once pending writes have landed. */
function memoryStore(initial: string | null = null) {
  const values = new Map<string, string>();
  if (initial !== null) values.set(THEME_PREFERENCE_KEY, initial);
  const store: KeyValueStore = {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => void values.set(key, value),
    deleteItem: async (key) => void values.delete(key),
  };
  return { store, cached: () => values.get(THEME_PREFERENCE_KEY) ?? null };
}

/** Saves that wait until the test answers them, in the order they were sent. */
function saves() {
  const calls: { preference: ThemePreference; answer: (result: ApiResult<Preferences>) => Promise<void> }[] = [];
  const save = vi.fn(
    (preference: ThemePreference) =>
      new Promise<ApiResult<Preferences>>((resolve) => {
        calls.push({ preference, answer: (result) => act(async () => resolve(result)) });
      }),
  );
  return { save, calls };
}

/**
 * Reads of the server that wait until the test answers them. Each `load()` is a new read function,
 * as the provider makes each time the session is confirmed.
 */
function reads() {
  const calls: { signal: AbortSignal; answer: (result: ApiResult<Preferences>) => Promise<void> }[] = [];
  const load = () =>
    vi.fn(
      (signal: AbortSignal) =>
        new Promise<ApiResult<Preferences>>((resolve) => {
          calls.push({ signal, answer: (result) => act(async () => resolve(result)) });
        }),
    );
  return { load, calls };
}

function renderTheme(options: Partial<ThemePreferenceOptions> & { store: KeyValueStore }) {
  const onSaveFailed = vi.fn();
  const hook = renderHook((props: Partial<ThemePreferenceOptions>) => useThemePreferenceState({ load: null, save: null, onSaveFailed, ...options, ...props }), {
    initialProps: {},
  });
  return { hook, onSaveFailed, current: () => hook.result.current };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  memory.clear();
});

describe('at launch', () => {
  it('isn’t ready until the cache has been read, then opens in the cached theme', async () => {
    const { store } = memoryStore('dark');
    const { current } = renderTheme({ store });
    expect(current().ready).toBe(false);
    await waitFor(() => expect(current().ready).toBe(true));
    expect(current()).toMatchObject({ preference: 'dark', colorScheme: 'dark' });
  });

  it('follows the device on a first launch, with nothing cached', async () => {
    const { store, cached } = memoryStore();
    const { current } = renderTheme({ store });
    await waitFor(() => expect(current().ready).toBe(true));
    expect(current()).toMatchObject({ preference: 'system', colorScheme: undefined });
    expect(cached()).toBeNull();
  });
});

describe('the server’s theme', () => {
  it('wins once the person is signed in and it’s read, and is cached for the next launch', async () => {
    const { store, cached } = memoryStore('dark');
    const server = reads();
    const { hook, current } = renderTheme({ store });
    await waitFor(() => expect(current().ready).toBe(true));

    hook.rerender({ load: server.load() });
    expect(server.calls).toHaveLength(1);
    await server.calls[0]!.answer(preferences('light'));
    expect(current().preference).toBe('light');
    await waitFor(() => expect(cached()).toBe('light'));
  });

  it('is read again with each new read, as back in the foreground, and shows a change made on another device', async () => {
    const { store } = memoryStore('light');
    const server = reads();
    const { hook, current } = renderTheme({ store, load: server.load() });
    await waitFor(() => expect(current().ready).toBe(true));
    await server.calls[0]!.answer(preferences('light'));

    // The session is checked again (the provider passes null meanwhile), and confirmed.
    hook.rerender({ load: null });
    hook.rerender({ load: server.load() });
    expect(server.calls).toHaveLength(2);
    await server.calls[1]!.answer(preferences('dark'));
    expect(current().preference).toBe('dark');
  });

  it('isn’t read when signed out, and the cached theme stays', async () => {
    const { store, cached } = memoryStore('dark');
    const { current } = renderTheme({ store, load: null });
    await waitFor(() => expect(current().ready).toBe(true));
    expect(current().preference).toBe('dark');
    expect(cached()).toBe('dark');
  });

  it('leaves the cached theme in place, without a word, when it can’t be read', async () => {
    const { store, cached } = memoryStore('dark');
    const server = reads();
    const { hook, current, onSaveFailed } = renderTheme({ store, load: server.load() });
    await waitFor(() => expect(current().ready).toBe(true));

    await server.calls[0]!.answer({ ok: false, error: networkError });
    expect(current().preference).toBe('dark');

    hook.rerender({ load: server.load() });
    await server.calls[1]!.answer({ ok: false, error: serverError });
    expect(current().preference).toBe('dark');

    hook.rerender({ load: vi.fn(() => Promise.reject(new Error('boom'))) });
    await act(async () => undefined);
    expect(current().preference).toBe('dark');
    expect(cached()).toBe('dark');
    expect(onSaveFailed).not.toHaveBeenCalled();
  });

  it('drops a read still out when the person signs out', async () => {
    const { store } = memoryStore('dark');
    const server = reads();
    const { hook, current } = renderTheme({ store, load: server.load() });
    await waitFor(() => expect(current().ready).toBe(true));

    hook.rerender({ load: null });
    expect(server.calls[0]!.signal.aborted).toBe(true);
    await server.calls[0]!.answer(preferences('light'));
    expect(current().preference).toBe('dark');
  });
});

describe('changing the theme', () => {
  it('shows and caches the change at once, then saves it, and confirms the theme the server answers with', async () => {
    const { store, cached } = memoryStore('system');
    const { save, calls } = saves();
    const { current } = renderTheme({ store, save });
    await waitFor(() => expect(current().ready).toBe(true));

    act(() => current().setPreference('dark'));
    expect(current()).toMatchObject({ preference: 'dark', colorScheme: 'dark' });
    await waitFor(() => expect(cached()).toBe('dark'));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(save).toHaveBeenCalledWith('dark');

    await calls[0]!.answer(preferences('dark'));
    expect(current().preference).toBe('dark');

    // The confirmed theme is what a later failed save goes back to.
    act(() => current().setPreference('light'));
    await waitFor(() => expect(calls).toHaveLength(2));
    await calls[1]!.answer({ ok: false, error: networkError });
    expect(current().preference).toBe('dark');
  });

  it('goes back, in the cache too, and tells the person when the save fails', async () => {
    const { store, cached } = memoryStore('light');
    const server = reads();
    const { save, calls } = saves();
    const { current, onSaveFailed } = renderTheme({ store, load: server.load(), save });
    await waitFor(() => expect(current().ready).toBe(true));
    await server.calls[0]!.answer(preferences('light'));

    act(() => current().setPreference('dark'));
    await waitFor(() => expect(cached()).toBe('dark'));
    await waitFor(() => expect(calls).toHaveLength(1));
    await calls[0]!.answer({ ok: false, error: networkError });

    expect(current().preference).toBe('light');
    await waitFor(() => expect(cached()).toBe('light'));
    expect(onSaveFailed).toHaveBeenCalledExactlyOnceWith(networkError);
  });

  it('sends saves one at a time, and undoes and reports only the newest change failing', async () => {
    const { store } = memoryStore('system');
    const { save, calls } = saves();
    const { current, onSaveFailed } = renderTheme({ store, save });
    await waitFor(() => expect(current().ready).toBe(true));

    act(() => current().setPreference('light'));
    act(() => current().setPreference('dark'));
    // The second waits for the first.
    await waitFor(() => expect(calls).toHaveLength(1));
    await calls[0]!.answer({ ok: false, error: networkError });
    expect(current().preference).toBe('dark');
    expect(onSaveFailed).not.toHaveBeenCalled();

    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.preference).toBe('dark');
    await calls[1]!.answer({ ok: false, error: serverError });
    expect(current().preference).toBe('system');
    expect(onSaveFailed).toHaveBeenCalledExactlyOnceWith(serverError);
  });

  it('ignores the server’s theme read while a change is being saved, and keeps the change', async () => {
    const { store } = memoryStore('system');
    const server = reads();
    const { save, calls } = saves();
    const { hook, current } = renderTheme({ store, save });
    await waitFor(() => expect(current().ready).toBe(true));

    act(() => current().setPreference('dark'));
    await waitFor(() => expect(calls).toHaveLength(1));
    hook.rerender({ load: server.load() });
    await server.calls[0]!.answer(preferences('light'));
    expect(current().preference).toBe('dark');

    await calls[0]!.answer(preferences('dark'));
    expect(current().preference).toBe('dark');
  });

  it('ignores a read sent before a change but answered after its save', async () => {
    const { store } = memoryStore('system');
    const server = reads();
    const { save, calls } = saves();
    const { current } = renderTheme({ store, load: server.load(), save });
    await waitFor(() => expect(current().ready).toBe(true));

    act(() => current().setPreference('dark'));
    await waitFor(() => expect(calls).toHaveLength(1));
    await calls[0]!.answer(preferences('dark'));
    await server.calls[0]!.answer(preferences('system'));
    expect(current().preference).toBe('dark');
  });

  it('only caches the change when signed out', async () => {
    const { store, cached } = memoryStore('system');
    const { current } = renderTheme({ store, save: null });
    await waitFor(() => expect(current().ready).toBe(true));
    act(() => current().setPreference('light'));
    expect(current().preference).toBe('light');
    await waitFor(() => expect(cached()).toBe('light'));
  });

  it('sends nothing when the theme chosen is the one already in use', async () => {
    const { store } = memoryStore('dark');
    const { save } = saves();
    const { current } = renderTheme({ store, save });
    await waitFor(() => expect(current().ready).toBe(true));
    act(() => current().setPreference('dark'));
    expect(save).not.toHaveBeenCalled();
  });
});

describe('ThemePreferenceProvider', () => {
  const wrapper = ({ children }: { children: ReactNode }) => createElement(ThemePreferenceProvider, null, children);
  const signedIn = (api: object, check: string) => ({ api, signedIn: true, check, user: null });

  it('has what the operating system draws for the app follow the theme, and System remove the override', async () => {
    native.useSession.mockReturnValue({ api: null, signedIn: false, check: null, user: null });
    memory.set(THEME_PREFERENCE_KEY, 'dark');
    const { result } = renderHook(() => useThemePreference(), { wrapper });
    await waitFor(() => expect(native.setColorScheme).toHaveBeenLastCalledWith('dark'));
    act(() => result.current.setPreference('system'));
    expect(native.setColorScheme).toHaveBeenLastCalledWith('unspecified');
    expect(native.getPreferences).not.toHaveBeenCalled();
  });

  it('reads the server’s theme once the session is confirmed, and again each time it’s confirmed again', async () => {
    const api = {};
    native.useSession.mockReturnValue(signedIn(api, 'checking'));
    native.getPreferences.mockResolvedValue(preferences('dark'));
    const { result, rerender } = renderHook(() => useThemePreference(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(native.getPreferences).not.toHaveBeenCalled();

    native.useSession.mockReturnValue(signedIn(api, 'confirmed'));
    rerender();
    await waitFor(() => expect(result.current.preference).toBe('dark'));
    expect(native.getPreferences).toHaveBeenCalledWith(api, expect.any(AbortSignal));

    // Back in the foreground the session is checked and confirmed again; the theme changed elsewhere.
    native.getPreferences.mockResolvedValue(preferences('light'));
    native.useSession.mockReturnValue(signedIn(api, 'checking'));
    rerender();
    native.useSession.mockReturnValue(signedIn(api, 'confirmed'));
    rerender();
    await waitFor(() => expect(result.current.preference).toBe('light'));
    expect(native.getPreferences).toHaveBeenCalledTimes(2);
  });

  it('saves only the theme through the one API call, and says the theme wasn’t saved when it fails', async () => {
    const api = {};
    native.useSession.mockReturnValue(signedIn(api, 'confirmed'));
    native.getPreferences.mockResolvedValue(preferences('light'));
    native.updatePreferences.mockResolvedValue({ ok: false, error: networkError });
    const { result } = renderHook(() => useThemePreference(), { wrapper });
    await waitFor(() => expect(result.current.preference).toBe('light'));

    act(() => result.current.setPreference('dark'));
    await waitFor(() => expect(native.showFailure).toHaveBeenCalledWith("Your theme wasn't saved", networkError));
    expect(native.updatePreferences).toHaveBeenCalledWith(api, { theme: 'dark' });
    expect(result.current.preference).toBe('light');
  });
});
