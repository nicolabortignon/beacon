import type {ProfileUpdate, SessionResponse, User} from '@beacon/core';
import type {QueryClient} from '@tanstack/react-query';
import {useEffect, useSyncExternalStore} from 'react';
import {accountsApi} from './accounts';
import {sessionQueryKey} from './session';

/**
 * How someone wants Beacon to look (Menkent): like their device's setting (System), or always
 * Light or Dark. It's saved on their account, so it follows them to every device, and cached on
 * this one, so pages start in the right scheme before the app loads, even when signed out.
 */
export type ThemeChoice = 'system' | 'light' | 'dark';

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

/** The theme saved on the account, if the server sent a valid one. */
export function serverThemeChoice(user: User): ThemeChoice | undefined {
  // TODO(Menkent): `theme` arrives with Martin's feature/menkent-theme contract; until then the
  // generated User type doesn't have it.
  const {theme} = user as User & {theme?: unknown};
  return theme === 'system' || theme === 'light' || theme === 'dark' ? theme : undefined;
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

/**
 * Whenever the signed-in person's session loads or changes, takes the theme saved on their
 * account: it's one choice for all their devices. Returns a function that stops watching.
 */
export function watchThemeFromSession(queryClient: QueryClient): () => void {
  return queryClient.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    if (event.query.queryKey[0] !== sessionQueryKey[0]) return;
    const session = event.action.data as SessionResponse | undefined;
    const choice = session && serverThemeChoice(session.user);
    if (choice && choice !== cachedChoice()) setThemeChoice(choice);
  });
}

/**
 * Saves the choice on your own account, answering with the updated account.
 *
 * TODO(Menkent): the endpoint is assumed (`PATCH /api/v1/users/me` with `{theme}`) until Martin's
 * feature/menkent-theme contract lands. This is the one place to change.
 */
export function saveThemeChoice(theme: ThemeChoice): Promise<User> {
  const body = {theme} as ProfileUpdate & {theme: ThemeChoice};
  return accountsApi.updateProfile(body);
}
