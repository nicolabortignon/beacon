// @vitest-environment jsdom
// The theme hook (Menkent) against an in-memory cache and stand-in saves that each test answers when
// it chooses: the cached theme at launch, the server's once the session loads, a change shown and
// cached at once, and put back, with an alert, when its save fails.

import type { User } from '@beacon/core';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiError, ApiResult } from './api';
import type { KeyValueStore } from './storedSession';
import { THEME_PREFERENCE_KEY, type ThemePreference } from './themePreference';
import { ThemePreferenceProvider, useThemePreference, useThemePreferenceState, type ThemePreferenceOptions } from './useThemePreference';

const native = vi.hoisted(() => ({ setColorScheme: vi.fn(), showFailure: vi.fn(), useSession: vi.fn(), save: vi.fn() }));
const memory = vi.hoisted(() => new Map<string, string>());

vi.mock('react-native', () => ({ Appearance: { setColorScheme: native.setColorScheme } }));
vi.mock('./feedback', () => ({ showFailure: native.showFailure }));
vi.mock('./session', () => ({ useSession: native.useSession }));
vi.mock('./accountsApi', () => ({ saveThemePreference: native.save }));
vi.mock('./secureStore', () => ({
  secureStore: {
    getItem: async (key: string) => memory.get(key) ?? null,
    setItem: async (key: string, value: string) => void memory.set(key, value),
    deleteItem: async (key: string) => void memory.delete(key),
  },
}));

const person: User = {
  id: 'u1',
  email: 'ada@example.com',
  displayName: 'Ada Lovelace',
  jobTitle: null,
  department: null,
  location: null,
  pronouns: null,
  bio: null,
  timeZone: null,
  orgRole: 'member',
  status: 'active',
  createdAt: '2026-12-30T10:00:00Z',
};
const withTheme = (theme: ThemePreference) => ({ ...person, theme }) as User;
const networkError: ApiError = { kind: 'network' };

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
function server() {
  const calls: { preference: ThemePreference; answer: (result: ApiResult<unknown>) => Promise<void> }[] = [];
  const save = vi.fn(
    (preference: ThemePreference) =>
      new Promise<ApiResult<unknown>>((resolve) => {
        calls.push({ preference, answer: (result) => act(async () => resolve(result)) });
      }),
  );
  return { save, calls };
}

function renderTheme(options: Partial<ThemePreferenceOptions> & { store: KeyValueStore }) {
  const updateUser = vi.fn();
  const onSaveFailed = vi.fn();
  const hook = renderHook((props: Partial<ThemePreferenceOptions>) => useThemePreferenceState({ user: null, save: null, updateUser, onSaveFailed, ...options, ...props }), {
    initialProps: {},
  });
  return { hook, updateUser, onSaveFailed, current: () => hook.result.current };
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
  it('wins once the session has loaded, and is cached for the next launch', async () => {
    const { store, cached } = memoryStore('dark');
    const { hook, current } = renderTheme({ store });
    await waitFor(() => expect(current().ready).toBe(true));
    hook.rerender({ user: withTheme('light') });
    expect(current().preference).toBe('light');
    await waitFor(() => expect(cached()).toBe('light'));
  });

  it('changes the theme when it changes, as when the person chose another on a second device', async () => {
    const { store } = memoryStore('light');
    const { hook, current } = renderTheme({ store, user: withTheme('light') });
    await waitFor(() => expect(current().ready).toBe(true));
    hook.rerender({ user: withTheme('dark') });
    expect(current().preference).toBe('dark');
  });

  it('leaves the cached theme alone when the server doesn’t send one', async () => {
    const { store } = memoryStore('dark');
    const { current } = renderTheme({ store, user: person });
    await waitFor(() => expect(current().ready).toBe(true));
    expect(current().preference).toBe('dark');
  });
});

describe('changing the theme', () => {
  it('shows and caches the change at once, then saves it and records it on the session’s user', async () => {
    const { store, cached } = memoryStore('system');
    const { save, calls } = server();
    const { current, updateUser } = renderTheme({ store, user: withTheme('system'), save });
    await waitFor(() => expect(current().ready).toBe(true));

    act(() => current().setPreference('dark'));
    expect(current()).toMatchObject({ preference: 'dark', colorScheme: 'dark' });
    await waitFor(() => expect(cached()).toBe('dark'));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(save).toHaveBeenCalledWith('dark');

    await calls[0]!.answer({ ok: true, data: undefined });
    expect(current().preference).toBe('dark');
    expect(updateUser).toHaveBeenCalledWith({ ...person, theme: 'dark' });
  });

  it('goes back, in the cache too, and tells the person when the save fails', async () => {
    const { store, cached } = memoryStore('light');
    const { save, calls } = server();
    const { current, onSaveFailed, updateUser } = renderTheme({ store, user: withTheme('light'), save });
    await waitFor(() => expect(current().ready).toBe(true));

    act(() => current().setPreference('dark'));
    await waitFor(() => expect(cached()).toBe('dark'));
    await waitFor(() => expect(calls).toHaveLength(1));
    await calls[0]!.answer({ ok: false, error: networkError });

    expect(current().preference).toBe('light');
    await waitFor(() => expect(cached()).toBe('light'));
    expect(onSaveFailed).toHaveBeenCalledExactlyOnceWith(networkError);
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('sends saves one at a time, and reports only the newest change failing', async () => {
    const { store } = memoryStore('system');
    const { save, calls } = server();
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
    await calls[1]!.answer({ ok: true, data: undefined });
    expect(current().preference).toBe('dark');
  });

  it('keeps the change while it’s being saved, even if the server answers with the older theme meanwhile', async () => {
    const { store } = memoryStore('system');
    const { save, calls } = server();
    const { hook, current } = renderTheme({ store, user: withTheme('system'), save });
    await waitFor(() => expect(current().ready).toBe(true));

    act(() => current().setPreference('dark'));
    await waitFor(() => expect(calls).toHaveLength(1));
    hook.rerender({ user: withTheme('light') });
    expect(current().preference).toBe('dark');
    await calls[0]!.answer({ ok: true, data: undefined });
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
    const { save } = server();
    const { current } = renderTheme({ store, save });
    await waitFor(() => expect(current().ready).toBe(true));
    act(() => current().setPreference('dark'));
    expect(save).not.toHaveBeenCalled();
  });
});

describe('ThemePreferenceProvider', () => {
  const wrapper = ({ children }: { children: ReactNode }) => createElement(ThemePreferenceProvider, null, children);

  it('has what the operating system draws for the app follow the theme, and System remove the override', async () => {
    native.useSession.mockReturnValue({ user: null, api: null, signedIn: false, updateUser: vi.fn() });
    memory.set(THEME_PREFERENCE_KEY, 'dark');
    const { result } = renderHook(() => useThemePreference(), { wrapper });
    await waitFor(() => expect(native.setColorScheme).toHaveBeenLastCalledWith('dark'));
    act(() => result.current.setPreference('system'));
    expect(native.setColorScheme).toHaveBeenLastCalledWith('unspecified');
  });

  it('saves through the one API call, and says the theme wasn’t saved when it fails', async () => {
    const api = {};
    native.useSession.mockReturnValue({ user: withTheme('light'), api, signedIn: true, updateUser: vi.fn() });
    native.save.mockResolvedValue({ ok: false, error: networkError });
    const { result } = renderHook(() => useThemePreference(), { wrapper });
    await waitFor(() => expect(result.current.preference).toBe('light'));

    act(() => result.current.setPreference('dark'));
    await waitFor(() => expect(native.showFailure).toHaveBeenCalledWith("Your theme wasn't saved", networkError));
    expect(native.save).toHaveBeenCalledWith(api, 'dark');
    expect(result.current.preference).toBe('light');
  });
});
