import type {User} from '@beacon/core';
import {CLIENT_HEADER} from '@beacon/core';
import {act, renderHook} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import bootScript from '../../public/theme.js?raw';
import {member, sessionFor} from '../test/fixtures';
import {json, mockApi} from '../test/mockApi';
import {createQueryClient} from './queryClient';
import {sessionQueryKey} from './session';
import {
  colorSchemeFor,
  parseThemeChoice,
  saveThemeChoice,
  serverThemeChoice,
  setThemeChoice,
  THEME_STORAGE_KEY,
  useColorSchemePreference,
  useThemeChoice,
  watchThemeFromSession
} from './themePreference';

const page = document.documentElement;

/** `member`, as the server sends them once accounts carry a theme (Martin's Menkent contract). */
const withTheme = (theme: unknown): User => ({...member, theme}) as User;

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

  it('takes the theme saved on the account when the server sends a valid one', () => {
    expect(serverThemeChoice(withTheme('dark'))).toBe('dark');
    expect(serverThemeChoice(withTheme('system'))).toBe('system');
    expect(serverThemeChoice(member)).toBeUndefined();
    expect(serverThemeChoice(withTheme('sepia'))).toBeUndefined();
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

  it('does not stop the page loading when storage is turned off', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError');
    });
    expect(boot).not.toThrow();
    getItem.mockRestore();
  });
});

describe('watchThemeFromSession', () => {
  it('takes the theme saved on the account whenever the session loads', () => {
    const queryClient = createQueryClient({maxRetries: 0});
    const stop = watchThemeFromSession(queryClient);
    setThemeChoice('light');

    queryClient.setQueryData(sessionQueryKey, sessionFor(withTheme('dark')));
    expect(page.dataset.colorScheme).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    stop();
    queryClient.setQueryData(sessionQueryKey, sessionFor(withTheme('light')));
    expect(page.dataset.colorScheme).toBe('dark');
  });

  it('keeps this device’s choice while the server has no theme to give', () => {
    const queryClient = createQueryClient({maxRetries: 0});
    watchThemeFromSession(queryClient);
    setThemeChoice('dark');

    queryClient.setQueryData(sessionQueryKey, sessionFor(member));
    queryClient.setQueryData(sessionQueryKey, sessionFor(withTheme('sepia')));
    expect(page.dataset.colorScheme).toBe('dark');
  });
});

describe('saveThemeChoice', () => {
  it('saves the choice on your own account, naming the client for the CSRF guard', async () => {
    const api = mockApi({
      user: member,
      routes: {'PATCH /api/v1/users/me': ({body}) => json({...member, ...(body as object)})}
    });

    const saved = await saveThemeChoice('dark');

    expect(serverThemeChoice(saved)).toBe('dark');
    const [patch] = api.calls('PATCH /api/v1/users/me');
    expect(patch?.body).toEqual({theme: 'dark'});
    expect(patch?.headers.get(CLIENT_HEADER)).toBe('web');
  });
});
