// The person's theme for the whole app: System, Light or Dark, chosen in Options. The rules live in
// themePreference.ts; this runs them against React, the Keychain, the session and the server.

import type { User } from '@beacon/core';
import type { ColorScheme } from '@beacon/tokens';
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { Appearance } from 'react-native';
import { saveThemePreference } from './accountsApi';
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
  serverThemePreference,
  themeReducer,
  type ThemePreference,
  type UserWithTheme,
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
  /** The signed-in person as the server last described them; null when signed out or not yet confirmed. */
  readonly user: User | null;
  /** Saves the choice on the server; null when there's no one to save it for. */
  readonly save: ((preference: ThemePreference) => Promise<ApiResult<unknown>>) | null;
  /** Records the saved choice on the session's user, so the server's value and the choice agree. */
  readonly updateUser: (user: User) => void;
  /** Tells the person their newest change wasn't saved (it has already been undone). */
  readonly onSaveFailed: (error: ApiError) => void;
}

/** The hook behind ThemePreferenceProvider, with its dependencies passed in so tests can stand in for them. */
export function useThemePreferenceState({ store, user, save, updateUser, onSaveFailed }: ThemePreferenceOptions): ThemePreferenceValue {
  const [state, dispatch] = useReducer(themeReducer, initialThemeState);
  // Cache writes go one at a time, in order, and so do saves: the server ends up with the newest.
  const [writes] = useState(createSerialQueue);
  const [saves] = useState(createSerialQueue);
  /** What the cache holds, so it's only written when the theme changes. */
  const cached = useRef<ThemePreference | null>(null);
  /** The newest change: only its save's failure is undone and reported. */
  const latest = useRef(0);
  /** The session's user when a save finishes, which may be newer than when it started. */
  const currentUser = useRef(user);
  useEffect(() => {
    currentUser.current = user;
  }, [user]);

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

  // The server's value wins once the session has loaded, and whenever it changes (another device).
  const server = serverThemePreference(user);
  useEffect(() => {
    if (server !== undefined) dispatch({ type: 'server', preference: server });
  }, [server]);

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
          dispatch({ type: 'saved', preference: next, id });
          const person = currentUser.current;
          if (person === null) return;
          const saved: UserWithTheme = { ...person, theme: next };
          updateUser(saved);
        },
        () => failed({ kind: 'network' }),
      );
    },
    [preference, save, saves, updateUser, onSaveFailed],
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
  const { user, api, signedIn, updateUser } = useSession();
  const save = useMemo(
    () => (api !== null && signedIn ? (preference: ThemePreference) => saveThemePreference(api, preference) : null),
    [api, signedIn],
  );
  const value = useThemePreferenceState({ store: secureStore, user, save, updateUser, onSaveFailed: showNotSaved });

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
