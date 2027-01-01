// The theme's rules (Menkent): what the cache may hold, System by default, when the server is read,
// the server over the cache, a change showing at once and going back when its save fails, and what
// it maps to.

import { describe, expect, it } from 'vitest';
import type { KeyValueStore } from './storedSession';
import {
  DEFAULT_THEME_PREFERENCE,
  SYSTEM_THEME_HINT,
  THEME_CHOICES,
  THEME_PREFERENCE_KEY,
  appearanceFor,
  colorSchemeFor,
  initialThemeState,
  loadThemePreference,
  parseThemePreference,
  readsServerTheme,
  statusBarStyleFor,
  storedThemePreference,
  themeReducer,
  type ThemeAction,
  type ThemeState,
} from './themePreference';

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

describe('reading the server’s theme', () => {
  it('happens once the session is confirmed: on signing in, at launch, back in the foreground', () => {
    expect(readsServerTheme(true, 'confirmed')).toBe(true);
  });

  it('waits while the session is being checked, and skips a check that couldn’t reach the server', () => {
    expect(readsServerTheme(true, 'due')).toBe(false);
    expect(readsServerTheme(true, 'checking')).toBe(false);
    expect(readsServerTheme(true, 'unreachable')).toBe(false);
  });

  it('never happens when signed out', () => {
    expect(readsServerTheme(false, null)).toBe(false);
  });
});

describe('the server over the cache', () => {
  it('starts in System, and not loaded, so the splash screen waits', () => {
    expect(initialThemeState).toMatchObject({ loaded: false, preference: 'system' });
  });

  it('opens in the cached theme', () => {
    expect(reduce([{ type: 'cache-loaded', preference: 'dark' }])).toMatchObject({ loaded: true, preference: 'dark', confirmed: 'dark' });
  });

  it('takes the server’s theme once it’s read: the same person chose it on another device', () => {
    const state = reduce([
      { type: 'cache-loaded', preference: 'dark' },
      { type: 'server', preference: 'light', since: 0 },
    ]);
    expect(state).toMatchObject({ preference: 'light', confirmed: 'light' });
  });

  it('takes it again each time it’s read, as when the app comes back to the foreground', () => {
    const state = reduce([
      { type: 'cache-loaded', preference: 'system' },
      { type: 'server', preference: 'light', since: 0 },
      { type: 'server', preference: 'dark', since: 0 },
    ]);
    expect(state).toMatchObject({ preference: 'dark', confirmed: 'dark' });
  });

  it('ignores a cache read that finishes after the server has answered', () => {
    const state = reduce([
      { type: 'server', preference: 'light', since: 0 },
      { type: 'cache-loaded', preference: 'dark' },
    ]);
    expect(state).toMatchObject({ loaded: true, preference: 'light' });
  });

  it('keeps the person’s change while it’s being saved, rather than an older answer from the server', () => {
    const state = reduce([
      { type: 'cache-loaded', preference: 'system' },
      { type: 'chosen', preference: 'dark', id: 1, saving: true },
      { type: 'server', preference: 'system', since: 1 },
    ]);
    expect(state).toMatchObject({ preference: 'dark', confirmed: 'system', saving: 1 });
  });

  it('ignores a read sent before a change whose save has already been answered', () => {
    const loaded = reduce([{ type: 'cache-loaded', preference: 'system' }]);
    const since = loaded.changes;
    const saved = reduce(
      [
        { type: 'chosen', preference: 'dark', id: 1, saving: true },
        { type: 'saved', preference: 'dark', id: 1 },
        { type: 'server', preference: 'system', since },
      ],
      loaded,
    );
    expect(saved).toMatchObject({ preference: 'dark', confirmed: 'dark' });

    // Sent while a save was out, and answered after it: which of the two the server saw first is unknown.
    const during = reduce([{ type: 'chosen', preference: 'dark', id: 1, saving: true }], loaded);
    const after = reduce(
      [
        { type: 'saved', preference: 'dark', id: 1 },
        { type: 'server', preference: 'system', since: during.changes },
      ],
      during,
    );
    expect(after.preference).toBe('dark');
  });

  it('still lets a read the theme moved past mark it loaded, so the splash screen doesn’t wait for the cache', () => {
    const state = reduce([
      { type: 'chosen', preference: 'dark', id: 1, saving: true },
      { type: 'server', preference: 'light', since: 0 },
    ]);
    expect(state).toMatchObject({ loaded: true, preference: 'dark' });
  });
});

describe('changing the theme', () => {
  const loaded = reduce([{ type: 'cache-loaded', preference: 'system' }]);

  it('shows the change at once, before the server has answered', () => {
    expect(reduce([{ type: 'chosen', preference: 'dark', id: 1, saving: true }], loaded)).toMatchObject({ preference: 'dark', confirmed: 'system', saving: 1 });
  });

  it('keeps it once saved, with the server’s answer as the confirmed theme', () => {
    const state = reduce(
      [
        { type: 'chosen', preference: 'dark', id: 1, saving: true },
        { type: 'saved', preference: 'dark', id: 1 },
      ],
      loaded,
    );
    expect(state).toMatchObject({ preference: 'dark', confirmed: 'dark', saving: 0 });
  });

  it('shows what the server says it saved for the newest change', () => {
    const state = reduce(
      [
        { type: 'chosen', preference: 'dark', id: 1, saving: true },
        { type: 'saved', preference: 'light', id: 1 },
      ],
      loaded,
    );
    expect(state).toMatchObject({ preference: 'light', confirmed: 'light' });
  });

  it('doesn’t let an older save’s answer replace a newer change on screen', () => {
    const state = reduce(
      [
        { type: 'chosen', preference: 'light', id: 1, saving: true },
        { type: 'chosen', preference: 'dark', id: 2, saving: true },
        { type: 'saved', preference: 'light', id: 1 },
      ],
      loaded,
    );
    expect(state).toMatchObject({ preference: 'dark', confirmed: 'light', saving: 1 });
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

  it('takes the server’s theme again from a read sent once nothing was being saved', () => {
    const saved = reduce(
      [
        { type: 'chosen', preference: 'dark', id: 1, saving: true },
        { type: 'saved', preference: 'dark', id: 1 },
      ],
      loaded,
    );
    expect(reduce([{ type: 'server', preference: 'light', since: saved.changes }], saved).preference).toBe('light');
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

  it('tells screen readers what System means on its radio, and nothing extra on Light or Dark', () => {
    expect(THEME_CHOICES.map((choice) => choice.hint)).toEqual([SYSTEM_THEME_HINT, undefined, undefined]);
  });
});
