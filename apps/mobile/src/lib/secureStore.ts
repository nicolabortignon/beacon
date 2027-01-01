// Keychain (iOS) or Keystore-backed storage (Android) for the server address and the session token.
// The rules for what is stored live in storedSession.ts.

import * as SecureStore from 'expo-secure-store';
import { SESSION_TOKEN_KEY, type KeyValueStore } from './storedSession';

/**
 * The token is readable once the device has been unlocked after a restart, and never leaves this
 * device: it isn't restored onto another device from a backup.
 */
const TOKEN_OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

/** The server address isn't secret; restored onto a new device, it saves typing it again. */
const DEFAULT_OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

function optionsFor(key: string): SecureStore.SecureStoreOptions {
  return key === SESSION_TOKEN_KEY ? TOKEN_OPTIONS : DEFAULT_OPTIONS;
}

export const secureStore: KeyValueStore = {
  getItem: (key) => SecureStore.getItemAsync(key, optionsFor(key)),
  setItem: (key, value) => SecureStore.setItemAsync(key, value, optionsFor(key)),
  deleteItem: (key) => SecureStore.deleteItemAsync(key, optionsFor(key)),
};
