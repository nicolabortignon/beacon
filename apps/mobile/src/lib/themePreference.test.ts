// The theme's rules (Menkent): what the cache may hold, System by default, the server over the
// cache, a change showing at once and going back when its save fails, and what it maps to.

import type { User } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import type { KeyValueStore } from './storedSession';
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_CHOICES,
  THEME_PREFERENCE_KEY,
  appearanceFor,
  colorSchemeFor,
  initialThemeState,
  loadThemePreference,
  parseThemePreference,
  serverThemePreference,
  statusBarStyleFor,
  storedThemePreference,
  themeReducer,
  type ThemeAction,
  type ThemeState,
} from './themePreference';

const user: User = {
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

const reduce = (actions: readonly ThemeAction[], state: ThemeState = initialThemeState) => actions.reduce(themeReducer, state);

describe('parsing a stored or sent theme', () => {
  it('accepts the three themes', () => {
    expect(parseThemePreference('system')).toBe('system');
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('dark')).toBe('dark');
  });

  it('rejects anything else, including other spellings', () => {
    for (const value of ['Dark', ' dark', 'sepia', '', null, undefined, 1, {}, ['dark']]) {
      expect(parseThemePreference(value)).toBeUndefined();
    }
  });
});

describe('the cached theme', () => {
  it('is System when nothing has been cached', () => {
    expect(DEFAULT_THEME_PREFERENCE).toBe('system');
    expect(storedThemePreference(null)).toBe('system');
  });

  it('is System when the cache holds something this app doesn’t know', () => {
    expect(storedThemePreference('high-contrast')).toBe('system');
    expect(storedThemePreference('')).toBe('system');
  });

  it('is what was cached otherwise', () => {
    expect(storedThemePreference('dark')).toBe('dark');
    expect(storedThemePreference('light')).toBe('light');
  });

  it('is read from its own key, and a store that fails leaves the app following the device', async () => {
    const asked: string[] = [];
    const store = (value: string | null, fail = false): KeyValueStore => ({
      getItem: async (key) => {
        asked.push(key);
        if (fail) throw new Error('Keychain locked');
        return value;
      },
      setItem: async () => undefined,
      deleteItem: async () => undefined,
    });
    expect(await loadThemePreference(store('light'))).toBe('light');
    expect(asked).toEqual([THEME_PREFERENCE_KEY]);
    expect(await loadThemePreference(store('dark', true))).toBe('system');
  });
});

describe('the server’s theme', () => {
  it('is read from the signed-in person', () => {
    expect(serverThemePreference({ ...user, theme: 'dark' } as User)).toBe('dark');
  });

  it('is unknown when signed out, from a server without themes, or when it isn’t one this app knows', () => {
    expect(serverThemePreference(null)).toBeUndefined();
    expect(serverThemePreference(user)).toBeUndefined();
    expect(serverThemePreference({ ...user, theme: 'sepia' } as User)).toBeUndefined();
  });
});

describe('the server over the cache', () => {
  it('starts in System, and not loaded, so the splash screen waits', () => {
    expect(initialThemeState).toMatchObject({ loaded: false, preference: 'system' });
  });

  it('opens in the cached theme', () => {
    expect(reduce([{ type: 'cache-loaded', preference: 'dark' }])).toMatchObject({ loaded: true, preference: 'dark', confirmed: 'dark' });
  });

  it('takes the server’s theme once the session loads: the same person chose it on another device', () => {
    const state = reduce([
      { type: 'cache-loaded', preference: 'dark' },
      { type: 'server', preference: 'light' },
    ]);
    expect(state).toMatchObject({ preference: 'light', confirmed: 'light' });
  });

  it('ignores a cache read that finishes after the server has answered', () => {
    const state = reduce([
      { type: 'server', preference: 'light' },
      { type: 'cache-loaded', preference: 'dark' },
    ]);
    expect(state).toMatchObject({ loaded: true, preference: 'light' });
  });

  it('keeps the person’s change while it’s being saved, rather than an older answer from the server', () => {
    const state = reduce([
      { type: 'cache-loaded', preference: 'system' },
      { type: 'chosen', preference: 'dark', id: 1, saving: true },
      { type: 'server', preference: 'system' },
    ]);
    expect(state.preference).toBe('dark');
  });
});

describe('changing the theme', () => {
  const loaded = reduce([{ type: 'cache-loaded', preference: 'system' }]);

  it('shows the change at once, before the server has answered', () => {
    expect(reduce([{ type: 'chosen', preference: 'dark', id: 1, saving: true }], loaded)).toMatchObject({ preference: 'dark', confirmed: 'system', saving: 1 });
  });

  it('keeps it once saved', () => {
    const state = reduce(
      [
        { type: 'chosen', preference: 'dark', id: 1, saving: true },
        { type: 'saved', preference: 'dark', id: 1 },
      ],
      loaded,
    );
    expect(state).toMatchObject({ preference: 'dark', confirmed: 'dark', saving: 0 });
  });

  it('goes back to the last saved theme when the save fails', () => {
    const state = reduce(
      [
        { type: 'chosen', preference: 'dark', id: 1, saving: true },
        { type: 'save-failed', id: 1 },
      ],
      loaded,
    );
    expect(state).toMatchObject({ preference: 'system', saving: 0 });
  });

  it('goes back to the last theme the server accepted, not the one just before, when the newest of several fails', () => {
    const state = reduce(
      [
        { type: 'chosen', preference: 'light', id: 1, saving: true },
        { type: 'chosen', preference: 'dark', id: 2, saving: true },
        { type: 'saved', preference: 'light', id: 1 },
        { type: 'save-failed', id: 2 },
      ],
      loaded,
    );
    expect(state.preference).toBe('light');

    const bothFailed = reduce(
      [
        { type: 'chosen', preference: 'light', id: 1, saving: true },
        { type: 'chosen', preference: 'dark', id: 2, saving: true },
        { type: 'save-failed', id: 1 },
        { type: 'save-failed', id: 2 },
      ],
      loaded,
    );
    expect(bothFailed.preference).toBe('system');
  });

  it('doesn’t undo a newer change when an older save fails', () => {
    const state = reduce(
      [
        { type: 'chosen', preference: 'light', id: 1, saving: true },
        { type: 'chosen', preference: 'dark', id: 2, saving: true },
        { type: 'save-failed', id: 1 },
      ],
      loaded,
    );
    expect(state).toMatchObject({ preference: 'dark', saving: 1 });
  });

  it('only caches the change when there’s no one to save it for', () => {
    expect(reduce([{ type: 'chosen', preference: 'light', id: 1, saving: false }], loaded)).toMatchObject({ preference: 'light', confirmed: 'light', saving: 0 });
  });

  it('takes the server’s theme again once nothing is being saved', () => {
    const state = reduce(
      [
        { type: 'chosen', preference: 'dark', id: 1, saving: true },
        { type: 'saved', preference: 'dark', id: 1 },
        { type: 'server', preference: 'light' },
      ],
      loaded,
    );
    expect(state.preference).toBe('light');
  });
});

describe('what the theme maps to', () => {
  it('gives ThemeProvider Light or Dark, and nothing for System, which follows the device', () => {
    expect(colorSchemeFor('light')).toBe('light');
    expect(colorSchemeFor('dark')).toBe('dark');
    expect(colorSchemeFor('system')).toBeUndefined();
  });

  it('overrides what the operating system draws for the app only for Light or Dark', () => {
    expect(appearanceFor('light')).toBe('light');
    expect(appearanceFor('dark')).toBe('dark');
    expect(appearanceFor('system')).toBe('unspecified');
  });

  it('sets the status bar’s content against the theme in use', () => {
    expect(statusBarStyleFor('dark')).toBe('light');
    expect(statusBarStyleFor('light')).toBe('dark');
  });

  it('offers System, Light and Dark, in that order', () => {
    expect(THEME_CHOICES.map((choice) => choice.label)).toEqual(['System', 'Light', 'Dark']);
  });
});
