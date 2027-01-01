import {CLIENT_HEADER} from '@beacon/core';
import {MutationObserver, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import bootScript from '../../public/theme.js?raw';
import {member} from '../test/fixtures';
import {type MockApiOptions, mockApi, problem} from '../test/mockApi';
import {createQueryClient} from './queryClient';
import {
  colorSchemeFor,
  parseThemeChoice,
  preferencesQuery,
  saveThemeChoice,
  setThemeChoice,
  THEME_SAVE_KEY,
  THEME_STORAGE_KEY,
  useColorSchemePreference,
  useThemeChoice,
  useThemeFromAccount
} from './themePreference';

const page = document.documentElement;

afterEach(() => {
  setThemeChoice('system');
});

describe('theme choice values', () => {
  it('reads System, Light and Dark, and anything else as System', () => {
    expect(parseThemeChoice('system')).toBe('system');
    expect(parseThemeChoice('light')).toBe('light');
    expect(parseThemeChoice('dark')).toBe('dark');
    expect(parseThemeChoice(null)).toBe('system');
    expect(parseThemeChoice('Dark')).toBe('system');
    expect(parseThemeChoice(42)).toBe('system');
  });

  it('gives S2 a colour scheme only when one is chosen: System follows the device', () => {
    expect(colorSchemeFor('system')).toBeUndefined();
    expect(colorSchemeFor('light')).toBe('light');
    expect(colorSchemeFor('dark')).toBe('dark');
  });
});

describe('setThemeChoice', () => {
  it('caches the choice on this device and applies it to the page at once', () => {
    setThemeChoice('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(page.dataset.colorScheme).toBe('dark');

    setThemeChoice('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(page.dataset.colorScheme).toBe('light');
  });

  it('leaves nothing behind for System, so the page follows the device', () => {
    setThemeChoice('dark');
    setThemeChoice('system');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(page.hasAttribute('data-color-scheme')).toBe(false);
  });

  it('still holds the choice for this visit when storage is full or turned off', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    const {result} = renderHook(() => useThemeChoice());

    act(() => setThemeChoice('dark'));
    expect(result.current).toBe('dark');
    expect(page.dataset.colorScheme).toBe('dark');

    setItem.mockRestore();
  });
});

describe('useThemeChoice', () => {
  it('starts from the cached choice, System when there is none', () => {
    expect(renderHook(() => useThemeChoice()).result.current).toBe('system');
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    expect(renderHook(() => useThemeChoice()).result.current).toBe('light');
  });

  it('follows changes made here and in other tabs', () => {
    const {result} = renderHook(() => useThemeChoice());

    act(() => setThemeChoice('dark'));
    expect(result.current).toBe('dark');

    // Another tab chose Light: the storage event is how this one hears of it.
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {key: THEME_STORAGE_KEY, newValue: 'light'})
      );
    });
    expect(result.current).toBe('light');
    expect(page.dataset.colorScheme).toBe('light');
  });
});

describe('useColorSchemePreference', () => {
  it('gives the chosen scheme, or undefined for System', () => {
    const {result} = renderHook(() => useColorSchemePreference());
    expect(result.current).toBeUndefined();

    act(() => setThemeChoice('dark'));
    expect(result.current).toBe('dark');
  });

  it('puts the cached choice on the page, in case the boot script did not run', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    renderHook(() => useColorSchemePreference());
    expect(page.dataset.colorScheme).toBe('dark');
  });
});

describe('the boot script (public/theme.js)', () => {
  const boot = () => new Function(bootScript)();

  it('applies Light or Dark before the app loads', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    boot();
    expect(page.dataset.colorScheme).toBe('dark');

    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    boot();
    expect(page.dataset.colorScheme).toBe('light');
  });

  it('leaves the page to follow the device for System or anything unexpected', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'sepia');
    boot();
    expect(page.hasAttribute('data-color-scheme')).toBe(false);
  });

  it('leaves no globals behind when it runs at the top of the page, as a script tag does', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    const before = new Set(Object.keys(globalThis));
    // An indirect eval runs at the top level, like a classic <script>: a top-level `var` there
    // becomes a property of the page's global object.
    (0, eval)(bootScript);
    expect(page.dataset.colorScheme).toBe('dark');
    expect(Object.keys(globalThis).filter(key => !before.has(key))).toEqual([]);
  });

  it('does not stop the page loading when storage is turned off', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError');
    });
    expect(boot).not.toThrow();
    getItem.mockRestore();
  });
});

describe('useThemeFromAccount', () => {
  /** Runs the hook signed in as `member`, against a mock server. */
  function renderWithAccount(options: MockApiOptions = {}) {
    const api = mockApi({user: member, ...options});
    const queryClient = createQueryClient({maxRetries: 0});
    const wrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    return {queryClient, ...renderHook(() => useThemeFromAccount(), {wrapper})};
  }

  it('takes the theme saved on the account over this device’s', async () => {
    setThemeChoice('light');
    renderWithAccount({theme: 'dark'});

    await waitFor(() => expect(page.dataset.colorScheme).toBe('dark'));
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });

  it('keeps this device’s choice when the account’s can’t be loaded', async () => {
    setThemeChoice('dark');
    const {queryClient} = renderWithAccount({
      routes: {'GET /api/v1/me/preferences': () => problem(503, 'busy')}
    });

    await waitFor(() =>
      expect(queryClient.getQueryState(preferencesQuery.queryKey)?.status).toBe('error')
    );
    expect(page.dataset.colorScheme).toBe('dark');
  });

  it('leaves a choice being saved alone, then follows the account', async () => {
    const queryClient = createQueryClient({maxRetries: 0});
    let finishSave: () => void = () => {};
    const save = new MutationObserver(queryClient, {
      mutationKey: THEME_SAVE_KEY,
      mutationFn: () => new Promise<void>(resolve => (finishSave = resolve))
    });
    void save.mutate();
    setThemeChoice('dark');
    mockApi({user: member, theme: 'light'});
    const wrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    renderHook(() => useThemeFromAccount(), {wrapper});

    await waitFor(() =>
      expect(queryClient.getQueryData(preferencesQuery.queryKey)).toEqual({theme: 'light'})
    );
    expect(page.dataset.colorScheme).toBe('dark');

    await act(async () => finishSave());
    await waitFor(() => expect(page.dataset.colorScheme).toBe('light'));
  });
});

describe('saveThemeChoice', () => {
  it('saves the choice in your own preferences, naming the client for the CSRF guard', async () => {
    const api = mockApi({user: member});

    expect(await saveThemeChoice('dark')).toEqual({theme: 'dark'});

    const [patch] = api.calls('PATCH /api/v1/me/preferences');
    expect(patch?.body).toEqual({theme: 'dark'});
    expect(patch?.headers.get(CLIENT_HEADER)).toBe('web');
  });
});
