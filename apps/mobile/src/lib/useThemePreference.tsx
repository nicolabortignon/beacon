// The person's theme for the whole app: System, Light or Dark, chosen in Options. The rules live in
// themePreference.ts; this runs them against React, the Keychain, the session and the server.

import type { Preferences } from '@beacon/core';
import type { ColorScheme } from '@beacon/tokens';
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { Appearance } from 'react-native';
import { getPreferences, updatePreferences } from './accountsApi';
import type { ApiError, ApiResult } from './api';
import { showFailure } from './feedback';
import { secureStore } from './secureStore';
import { useSession } from './session';
import { createSerialQueue, type KeyValueStore } from './storedSession';
import {
  THEME_PREFERENCE_KEY,
  appearanceFor,
  colorSchemeFor,
  initialThemeState,
  loadThemePreference,
  readsServerTheme,
  themeReducer,
  type ThemePreference,
} from './themePreference';

/** The alert's title when a change couldn't be saved; its message says why, and to try again. */
export const THEME_NOT_SAVED = "Your theme wasn't saved";

export interface ThemePreferenceValue {
  /** False until the cached choice has been read; the splash screen stays up until then. */
  readonly ready: boolean;
  readonly preference: ThemePreference;
  /** For ui-native's ThemeProvider: undefined (System) follows the device. */
  readonly colorScheme: ColorScheme | undefined;
  /** Shows the choice at once and caches it, then saves it for the signed-in person. */
  setPreference(preference: ThemePreference): void;
}

export interface ThemePreferenceOptions {
  /** Where the choice is cached on the device. */
  readonly store: KeyValueStore;
  /**
   * Reads the person's preferences from the server; null while there's nothing to read (signed out,
   * or the session not yet confirmed). Each new function is read once, so a new one means "read
   * again": the provider makes one each time the session is confirmed.
   */
  readonly load: ((signal: AbortSignal) => Promise<ApiResult<Preferences>>) | null;
  /** Saves the choice on the server and answers with what it holds; null when there's no one to save it for. */
  readonly save: ((preference: ThemePreference) => Promise<ApiResult<Preferences>>) | null;
  /** Tells the person their newest change wasn't saved (it has already been undone). */
  readonly onSaveFailed: (error: ApiError) => void;
}

/** The hook behind ThemePreferenceProvider, with its dependencies passed in so tests can stand in for them. */
export function useThemePreferenceState({ store, load, save, onSaveFailed }: ThemePreferenceOptions): ThemePreferenceValue {
  const [state, dispatch] = useReducer(themeReducer, initialThemeState);
  // Cache writes go one at a time, in order, and so do saves: the server ends up with the newest.
  const [writes] = useState(createSerialQueue);
  const [saves] = useState(createSerialQueue);
  /** What the cache holds, so it's only written when the theme changes. */
  const cached = useRef<ThemePreference | null>(null);
  /** The newest change: only its save's failure is undone and reported. */
  const latest = useRef(0);
  /** The reducer's count of changes and saves, for a read of the server to say when it was sent. */
  const changes = useRef(state.changes);
  useEffect(() => {
    changes.current = state.changes;
  }, [state.changes]);

  // Launch: the cached choice, so the app opens in the person's theme.
  useEffect(() => {
    let active = true;
    loadThemePreference(store).then((preference) => {
      if (!active) return;
      cached.current = preference;
      dispatch({ type: 'cache-loaded', preference });
    });
    return () => {
      active = false;
    };
  }, [store]);

  // The server's value wins once it arrives, unless the theme moved on while it was being read. If it
  // can't be read (offline, a server error), the cached choice stays, without a word: the next read
  // tries again. A 401 ends the session, which the API client tells the session about.
  useEffect(() => {
    if (load === null) return;
    const controller = new AbortController();
    const since = changes.current;
    load(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted && result.ok) dispatch({ type: 'server', preference: result.data.theme, since });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [load]);

  // The cache follows what's shown: changes at once, and going back after a failed save.
  const { loaded, preference } = state;
  useEffect(() => {
    if (!loaded || cached.current === preference) return;
    cached.current = preference;
    writes(() => store.setItem(THEME_PREFERENCE_KEY, preference)).catch(() => {
      // Not cached: the next launch opens in the previous theme until the server's value arrives.
    });
  }, [loaded, preference, store, writes]);

  const setPreference = useCallback(
    (next: ThemePreference) => {
      if (next === preference) return;
      latest.current += 1;
      const id = latest.current;
      dispatch({ type: 'chosen', preference: next, id, saving: save !== null });
      if (save === null) return;
      const failed = (error: ApiError) => {
        dispatch({ type: 'save-failed', id });
        if (id === latest.current) onSaveFailed(error);
      };
      saves(() => save(next)).then(
        (result) => {
          if (!result.ok) {
            failed(result.error);
            return;
          }
          dispatch({ type: 'saved', preference: result.data.theme, id });
        },
        () => failed({ kind: 'network' }),
      );
    },
    [preference, save, saves, onSaveFailed],
  );

  return useMemo(
    () => ({ ready: loaded, preference, colorScheme: colorSchemeFor(preference), setPreference }),
    [loaded, preference, setPreference],
  );
}

const ThemePreferenceContext = createContext<ThemePreferenceValue | null>(null);

const showNotSaved = (error: ApiError) => showFailure(THEME_NOT_SAVED, error);

/** Provides the person's theme; goes inside SessionProvider, and around ui-native's ThemeProvider. */
export function ThemePreferenceProvider({ children }: { children: ReactNode }) {
  const { api, signedIn, check } = useSession();
  // A new read each time the session is confirmed (see readsServerTheme).
  const reads = readsServerTheme(signedIn, check);
  const load = useMemo(() => (api !== null && reads ? (signal: AbortSignal) => getPreferences(api, signal) : null), [api, reads]);
  const save = useMemo(
    () => (api !== null && signedIn ? (theme: ThemePreference) => updatePreferences(api, { theme }) : null),
    [api, signedIn],
  );
  const value = useThemePreferenceState({ store: secureStore, load, save, onSaveFailed: showNotSaved });

  // What the operating system draws for the app (alerts, pickers, the keyboard, Android's navigation
  // bar) follows the theme too, instead of the device.
  const { ready, preference } = value;
  useEffect(() => {
    if (ready) Appearance.setColorScheme(appearanceFor(preference));
  }, [ready, preference]);

  return <ThemePreferenceContext.Provider value={value}>{children}</ThemePreferenceContext.Provider>;
}

export function useThemePreference(): ThemePreferenceValue {
  const value = useContext(ThemePreferenceContext);
  if (value === null) throw new Error('useThemePreference must be used inside <ThemePreferenceProvider>');
  return value;
}
