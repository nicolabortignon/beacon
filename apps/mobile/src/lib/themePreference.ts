// The person's theme (Options: System, Light or Dark), and the rules for it, without React or native
// modules, so they can be unit-tested in Node. useThemePreference.tsx runs them against React, the
// Keychain and the server.
//
// - The choice is cached on the device, and the cache is read before the splash screen hides, so the
//   app opens in the right theme without a flash. Signing out keeps it, like the server address.
// - The server's value (GET /me/preferences) wins once it arrives: it's the same person's choice on
//   every device. It's read each time the session is confirmed, so a change made on another device
//   shows when the app comes back to the foreground. If it can't be read, the cached choice stays.
// - A change shows at once and is cached straight away, then saved (PATCH /me/preferences). Saves go
//   one at a time, and what the server answers is the confirmed theme; if the newest save fails, the
//   theme goes back to the last one the server confirmed.

import type { Theme } from '@beacon/core';
import type { ColorScheme } from '@beacon/tokens';
import type { SessionCheck } from './sessionState';
import type { KeyValueStore } from './storedSession';

/** The contract's `Theme`: the person's choice in Options. */
export type ThemePreference = Theme;

/** Until the person chooses, the app follows the device. */
export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system';

/** Where the choice is cached on the device (it isn't a secret: see secureStore.ts). */
export const THEME_PREFERENCE_KEY = 'beacon.theme';

/** What System means: shown under the choices, and the System radio's hint for screen readers. */
export const SYSTEM_THEME_HINT = "System follows your device's setting.";

export const THEME_CHOICES: readonly { readonly value: ThemePreference; readonly label: string; readonly hint?: string }[] = [
  { value: 'system', label: 'System', hint: SYSTEM_THEME_HINT },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/** A theme from storage or the server, or undefined for anything else. */
export function parseThemePreference(value: unknown): ThemePreference | undefined {
  return value === 'system' || value === 'light' || value === 'dark' ? value : undefined;
}

/** The cached choice; System when there's none, or it isn't one this app knows. */
export function storedThemePreference(saved: string | null): ThemePreference {
  return parseThemePreference(saved) ?? DEFAULT_THEME_PREFERENCE;
}

/** Reads the cached choice. Never throws: if the store can't be read, the app follows the device. */
export async function loadThemePreference(store: KeyValueStore): Promise<ThemePreference> {
  return storedThemePreference(await store.getItem(THEME_PREFERENCE_KEY).catch(() => null));
}

/** For ui-native's ThemeProvider: Light or Dark, or undefined for System, which follows the device. */
export function colorSchemeFor(preference: ThemePreference): ColorScheme | undefined {
  return preference === 'system' ? undefined : preference;
}

/**
 * For React Native's `Appearance.setColorScheme`, so what the operating system draws for the app
 * (alerts, pickers, the keyboard, Android's navigation bar) matches the theme. System removes the
 * override.
 */
export function appearanceFor(preference: ThemePreference): ColorScheme | 'unspecified' {
  return preference === 'system' ? 'unspecified' : preference;
}

/** The status bar's content: light on the dark theme, dark on the light one. */
export function statusBarStyleFor(scheme: ColorScheme): 'light' | 'dark' {
  return scheme === 'dark' ? 'light' : 'dark';
}

/**
 * Whether to read the person's theme from the server: each time the session is confirmed, which is
 * on signing in, at launch, back in the foreground (the session decides how often) and on pull to
 * refresh. Never when signed out, and not before the server has accepted a stored session.
 */
export function readsServerTheme(signedIn: boolean, check: SessionCheck | null): boolean {
  return signedIn && check === 'confirmed';
}

// State. `preference` is what's shown; `confirmed` is the last theme the server gave (or, before it
// has, the cached one), which a failed save goes back to.

export interface ThemeState {
  /** False until the cache has been read (or something fresher arrived first). */
  readonly loaded: boolean;
  readonly preference: ThemePreference;
  readonly confirmed: ThemePreference;
  /** The newest change; only its save decides whether to go back. */
  readonly latest: number;
  /** Saves sent and not yet answered. */
  readonly saving: number;
  /**
   * Counts changes and the answers to their saves, so a read of the server can tell whether the
   * theme moved on while it was out.
   */
  readonly changes: number;
}

export const initialThemeState: ThemeState = {
  loaded: false,
  preference: DEFAULT_THEME_PREFERENCE,
  confirmed: DEFAULT_THEME_PREFERENCE,
  latest: 0,
  saving: 0,
  changes: 0,
};

export type ThemeAction =
  | { readonly type: 'cache-loaded'; readonly preference: ThemePreference }
  /** The server's theme, from a read sent when `changes` was `since`. */
  | { readonly type: 'server'; readonly preference: ThemePreference; readonly since: number }
  /** `saving` is false when there's no one to save for (signed out): the choice is only cached. */
  | { readonly type: 'chosen'; readonly preference: ThemePreference; readonly id: number; readonly saving: boolean }
  /** The save of change `id` succeeded, and the server answered with `preference`. */
  | { readonly type: 'saved'; readonly preference: ThemePreference; readonly id: number }
  | { readonly type: 'save-failed'; readonly id: number };

export function themeReducer(state: ThemeState, action: ThemeAction): ThemeState {
  switch (action.type) {
    case 'cache-loaded':
      // The server or the person may have spoken first; either is fresher than the cache.
      return state.loaded ? state : { ...state, loaded: true, preference: action.preference, confirmed: action.preference };
    case 'server':
      // A save in flight, or a change or save answered since the read was sent, is newer than what
      // the server said; the save's answer settles it, and the next read catches up.
      if (state.saving > 0 || action.since !== state.changes) return state.loaded ? state : { ...state, loaded: true };
      return { ...state, loaded: true, preference: action.preference, confirmed: action.preference };
    case 'chosen': {
      const changes = state.changes + 1;
      return action.saving
        ? { ...state, loaded: true, preference: action.preference, latest: action.id, saving: state.saving + 1, changes }
        : { ...state, loaded: true, preference: action.preference, confirmed: action.preference, latest: action.id, changes };
    }
    case 'saved':
      // Saves run in order, so the server now holds this one, even if a newer change is on its way.
      // Its answer is the confirmed theme, and, for the newest change, the one shown.
      return {
        ...state,
        preference: action.id === state.latest ? action.preference : state.preference,
        confirmed: action.preference,
        saving: Math.max(0, state.saving - 1),
        changes: state.changes + 1,
      };
    case 'save-failed': {
      const saving = Math.max(0, state.saving - 1);
      const changes = state.changes + 1;
      // An older change failing doesn't matter: the newer one is saved after it, and decides.
      return action.id === state.latest ? { ...state, preference: state.confirmed, saving, changes } : { ...state, saving, changes };
    }
  }
}
