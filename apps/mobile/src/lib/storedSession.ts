// What the app keeps on the device between launches, and the rules for it, without native modules
// (secureStore.ts and installMarker.ts provide them), so the rules can be unit-tested in Node.
//
// - The server address and the session token live in the Keychain (iOS) or Keystore-backed storage
//   (Android). iOS keeps Keychain items after an app is deleted, so a reinstalled app would find
//   the previous installation's token. An install marker kept outside the Keychain, which is deleted
//   with the app, identifies the first launch of an installation; that launch clears the secrets
//   before anything reads them.
// - The token is stored together with the server it belongs to and is only ever used with that
//   server, so it can't be sent to another server even if storage was left half-updated.

import { isRecord } from './api';

export const SERVER_URL_KEY = 'beacon.serverUrl';
export const SESSION_TOKEN_KEY = 'beacon.sessionToken';

/**
 * Keys holding secrets, cleared on the first launch after a reinstall. The server address isn't
 * secret, so it stays and a reinstalled app opens on sign-in for the same server.
 */
export const SECRET_KEYS: readonly string[] = [SESSION_TOKEN_KEY];

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

/** Proof that this installation has launched before, kept in storage that is deleted with the app. */
export interface InstallMarker {
  exists(): Promise<boolean>;
  create(): Promise<void>;
}

export type ReinstallCheck =
  /** The marker was there: nothing to do. */
  | 'existing-install'
  /** First launch of this installation: secrets cleared, marker written. */
  | 'cleared'
  /** First launch, but a secret couldn't be deleted: stored secrets must not be used this launch. */
  | 'clear-failed';

/**
 * Clears stored secrets on the first launch of an installation. The marker is written only after
 * every secret is gone, so a failed or interrupted clear is retried on the next launch.
 */
export async function clearSecretsAfterReinstall(
  store: KeyValueStore,
  marker: InstallMarker,
  keys: readonly string[] = SECRET_KEYS,
): Promise<ReinstallCheck> {
  // If the marker can't be read, assume a reinstall: signing in again is better than using a stale secret.
  if (await marker.exists().catch(() => false)) return 'existing-install';
  const deletions = await Promise.allSettled(keys.map((key) => store.deleteItem(key)));
  if (deletions.some((deletion) => deletion.status === 'rejected')) return 'clear-failed';
  await marker.create().catch(() => {
    // Retried before the next token is saved (see saveSessionToken), and on the next launch.
  });
  return 'cleared';
}

export interface StoredSession {
  readonly serverUrl: string | null;
  /** The token saved for `serverUrl`, if any. */
  readonly token: string | null;
}

/** Runs the reinstall check, then reads the server address and its token. Never throws. */
export async function loadStoredSession(store: KeyValueStore, marker: InstallMarker): Promise<StoredSession> {
  const check = await clearSecretsAfterReinstall(store, marker);
  const serverUrl = await store.getItem(SERVER_URL_KEY).catch(() => null);
  const saved = check === 'clear-failed' ? null : await store.getItem(SESSION_TOKEN_KEY).catch(() => null);
  return { serverUrl, token: tokenForServer(saved, serverUrl) };
}

/**
 * Saves the token for `server`. The install marker is written first if it's missing, so the next
 * launch doesn't take this installation for a new one and clear the token.
 */
export async function saveSessionToken(store: KeyValueStore, marker: InstallMarker, server: string, token: string): Promise<void> {
  if (!(await marker.exists().catch(() => false))) {
    await marker.create().catch(() => {
      // Nothing more to try: the token is still saved, and at worst the next launch asks to sign in.
    });
  }
  await store.setItem(SESSION_TOKEN_KEY, serializeSessionToken(server, token));
}

/** Written over the token when the Keychain won't delete it. `tokenForServer` never accepts it. */
export const SIGNED_OUT_TOMBSTONE = JSON.stringify({ v: 1, signedOut: true });

/**
 * Removes the stored token after a sign-out or a rejected token. If the Keychain refuses to delete
 * it, the token is overwritten with a tombstone instead: the next launch reads the token, so leaving
 * it would bring back a session the person ended (and, offline, the server never heard about).
 */
export async function clearSessionToken(store: KeyValueStore): Promise<'deleted' | 'overwritten' | 'failed'> {
  try {
    await store.deleteItem(SESSION_TOKEN_KEY);
    return 'deleted';
  } catch {
    // Fall back to overwriting it.
  }
  try {
    await store.setItem(SESSION_TOKEN_KEY, SIGNED_OUT_TOMBSTONE);
    return 'overwritten';
  } catch {
    return 'failed';
  }
}

export function serializeSessionToken(server: string, token: string): string {
  return JSON.stringify({ v: 1, server, token });
}

/** The stored token, but only when it was saved for `server`. */
export function tokenForServer(saved: string | null, server: string | null): string | null {
  if (saved === null || server === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(saved);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== 1 || parsed.server !== server) return null;
  return typeof parsed.token === 'string' && parsed.token !== '' ? parsed.token : null;
}

/**
 * Runs storage operations one at a time, in the order they were queued, so that, for example, the
 * token deletion of a sign-out can't complete after the save of the next sign-in.
 */
export function createSerialQueue(): <T>(operation: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (operation) => {
    const result = tail.then(operation);
    tail = result.catch(() => undefined);
    return result;
  };
}
