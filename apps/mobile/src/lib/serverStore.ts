// The connected server's address, kept in the Keychain (iOS) or Keystore-backed storage (Android).
// It isn't secret, but it lives next to the session token that arrives with sign-in (0.0.2).

import * as SecureStore from 'expo-secure-store';

const SERVER_URL_KEY = 'beacon.serverUrl';
const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

export function loadServerUrl(): Promise<string | null> {
  return SecureStore.getItemAsync(SERVER_URL_KEY, options);
}

export function saveServerUrl(url: string): Promise<void> {
  return SecureStore.setItemAsync(SERVER_URL_KEY, url, options);
}

export function clearServerUrl(): Promise<void> {
  return SecureStore.deleteItemAsync(SERVER_URL_KEY, options);
}
