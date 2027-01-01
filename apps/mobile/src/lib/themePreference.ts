// The person's theme (Options: System, Light or Dark), and the rules for it, without React or native
// modules, so they can be unit-tested in Node. useThemePreference.tsx runs them against React, the
// Keychain and the server.
//
// - The choice is cached on the device, and the cache is read before the splash screen hides, so the
//   app opens in the right theme without a flash.
// - The server's value wins once the session has loaded: it's the same person's choice on every
//   device.
// - A change shows at once and is cached straight away, then saved. Saves go one at a time; if the
//   newest one fails, the theme goes back to the last one the server accepted.

import type { ColorScheme } from '@beacon/tokens';
import type { User } from '@beacon/core';
import type { KeyValueStore } from './storedSession';

export type ThemePreference = 'system' | 'light' | 'dark';

/** Until the person chooses, the app follows the device. */
export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system';

/** Where the choice is cached on the device (it isn't a secret: see secureStore.ts). */
export const THEME_PREFERENCE_KEY = 'beacon.theme';

export const THEME_CHOICES: readonly { readonly value: ThemePreference; readonly label: string }[] = [
  { value: 'system', label: 'System' },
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
 * The signed-in user as the app keeps it, with their theme when the server sends one.
 * TODO(Menkent): `theme` comes with Martin's `feature/menkent-theme` and isn't in the generated API
 * types yet; once it is, this becomes plain `User`.
 */
export type UserWithTheme = User & { readonly theme?: ThemePreference };

/** The person's theme as the server last gave it, or undefined when it hasn't (yet) said. */
export function serverThemePreference(user: User | null): ThemePreference | undefined {
  return user === null ? undefined : parseThemePreference((user as { readonly theme?: unknown }).theme);
}

// State. `preference` is what's shown; `confirmed` is the last choice the server accepted (or, before
// it has said, the cached one), which a failed save goes back to.

export interface ThemeState {
  /** False until the cache has been read (or something fresher arrived first). */
  readonly loaded: boolean;
  readonly preference: ThemePreference;
  readonly confirmed: ThemePreference;
  /** The newest change; only its save decides whether to go back. */
  readonly latest: number;
  /** Saves sent and not yet answered. */
  readonly saving: number;
}

export const initialThemeState: ThemeState = {
  loaded: false,
  preference: DEFAULT_THEME_PREFERENCE,
  confirmed: DEFAULT_THEME_PREFERENCE,
  latest: 0,
  saving: 0,
};

export type ThemeAction =
  | { readonly type: 'cache-loaded'; readonly preference: ThemePreference }
  | { readonly type: 'server'; readonly preference: ThemePreference }
  /** `saving` is false when there's no one to save for (signed out): the choice is only cached. */
  | { readonly type: 'chosen'; readonly preference: ThemePreference; readonly id: number; readonly saving: boolean }
  | { readonly type: 'saved'; readonly preference: ThemePreference; readonly id: number }
  | { readonly type: 'save-failed'; readonly id: number };

export function themeReducer(state: ThemeState, action: ThemeAction): ThemeState {
  switch (action.type) {
    case 'cache-loaded':
      // The server or the person may have spoken first; either is fresher than the cache.
      return state.loaded ? state : { ...state, loaded: true, preference: action.preference, confirmed: action.preference };
    case 'server':
      // A save in flight is newer than whatever the server said before it; its answer settles it.
      if (state.saving > 0) return state.loaded ? state : { ...state, loaded: true };
      return { ...state, loaded: true, preference: action.preference, confirmed: action.preference };
    case 'chosen':
      return action.saving
        ? { ...state, loaded: true, preference: action.preference, latest: action.id, saving: state.saving + 1 }
        : { ...state, loaded: true, preference: action.preference, confirmed: action.preference, latest: action.id };
    case 'saved':
      // Saves run in order, so the server now holds this one, even if a newer change is on its way.
      return { ...state, confirmed: action.preference, saving: Math.max(0, state.saving - 1) };
    case 'save-failed': {
      const saving = Math.max(0, state.saving - 1);
      // An older change failing doesn't matter: the newer one is saved after it, and decides.
      return action.id === state.latest ? { ...state, preference: state.confirmed, saving } : { ...state, saving };
    }
  }
}
