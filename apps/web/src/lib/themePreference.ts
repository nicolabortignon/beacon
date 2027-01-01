import type {Preferences, Theme} from '@beacon/core';
import {queryOptions, useIsMutating, useQuery} from '@tanstack/react-query';
import {useEffect, useSyncExternalStore} from 'react';
import {accountsApi} from './accounts';

/**
 * How someone wants Beacon to look (Menkent): like their device's setting (System), or always
 * Light or Dark. It's saved on their account, so it follows them to every device, and cached on
 * this one, so pages start in the right scheme before the app loads, even when signed out.
 */
export type ThemeChoice = Theme;

/**
 * Where this device keeps the choice. public/theme.js reads the same key before the first paint;
 * its tests (in themePreference.test.ts) keep the two in step.
 */
export const THEME_STORAGE_KEY = 'beacon.theme';

/** A stored or sent value as a choice; anything unknown is System, the default. */
export function parseThemeChoice(value: unknown): ThemeChoice {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/** The scheme for S2's Provider and the page: none for System, so they follow the device. */
export function colorSchemeFor(choice: ThemeChoice): 'light' | 'dark' | undefined {
  return choice === 'system' ? undefined : choice;
}

// The choice for this visit when storage is full or turned off, so it still holds until reload.
let uncached: ThemeChoice | undefined;
const listeners = new Set<() => void>();

function cachedChoice(): ThemeChoice {
  if (uncached) return uncached;
  try {
    return parseThemeChoice(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

function cache(choice: ThemeChoice) {
  try {
    // System is the default, so it needs no entry.
    if (choice === 'system') localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, choice);
    uncached = undefined;
  } catch {
    uncached = choice;
  }
}

/** S2's page.css (and so the page's background and popovers) reads `<html data-color-scheme>`. */
function applyToPage(choice: ThemeChoice) {
  const scheme = colorSchemeFor(choice);
  if (scheme) document.documentElement.dataset.colorScheme = scheme;
  else delete document.documentElement.dataset.colorScheme;
}

function notify() {
  for (const listener of listeners) listener();
}

/** Chooses a theme on this device: cached, applied to the page and every hook at once. */
export function setThemeChoice(choice: ThemeChoice): void {
  cache(choice);
  applyToPage(choice);
  notify();
}

/** The choice as this device has it now. */
export function getThemeChoice(): ThemeChoice {
  return cachedChoice();
}

// Another tab changed the choice (or storage was cleared): follow it here too.
function followOtherTabs(event: StorageEvent) {
  if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
  uncached = undefined;
  applyToPage(cachedChoice());
  notify();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('storage', followOtherTabs);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', followOtherTabs);
  };
}

/** The choice as this device has it, updated when it changes here or in another tab. */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, cachedChoice, () => 'system');
}

/**
 * For S2's Provider in AppRoot: 'light' or 'dark' when chosen, undefined to follow the device. It
 * also puts the choice on the page, in case public/theme.js didn't load.
 */
export function useColorSchemePreference(): 'light' | 'dark' | undefined {
  const choice = useThemeChoice();
  useEffect(() => applyToPage(choice), [choice]);
  return colorSchemeFor(choice);
}

/** The signed-in person's preferences (`GET /me/preferences`), such as the theme. */
export const preferencesQuery = queryOptions({
  queryKey: ['preferences'],
  queryFn: ({signal}) => accountsApi.preferences(signal),
  // Checked again when the window regains focus once stale, so a choice made on another device
  // shows up.
  staleTime: 60_000
});

/** The key of every save of the theme, which run one at a time (see saveThemeChoice). */
export const THEME_SAVE_KEY = ['preferences', 'theme'] as const;

/**
 * In the signed-in frame: loads the theme saved on the account, which wins over this device's
 * (it's one choice for all their devices). While a choice made here is being saved, the account's
 * older answer is left alone.
 */
export function useThemeFromAccount(): void {
  const theme = useQuery(preferencesQuery).data?.theme;
  const saving = useIsMutating({mutationKey: THEME_SAVE_KEY}) > 0;
  useEffect(() => {
    if (theme === undefined || saving) return;
    const choice = parseThemeChoice(theme);
    if (choice !== getThemeChoice()) setThemeChoice(choice);
  }, [theme, saving]);
}

/** Saves the choice on your own account (`PATCH /me/preferences`), answering with them all. */
export function saveThemeChoice(theme: ThemeChoice): Promise<Preferences> {
  return accountsApi.updatePreferences({theme});
}
