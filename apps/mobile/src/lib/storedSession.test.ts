import { describe, expect, it } from 'vitest';
import {
  SERVER_URL_KEY,
  SESSION_TOKEN_KEY,
  clearSecretsAfterReinstall,
  clearSessionToken,
  createSerialQueue,
  loadStoredSession,
  saveSessionToken,
  serializeSessionToken,
  tokenForServer,
  type InstallMarker,
  type KeyValueStore,
} from './storedSession';

const SERVER = 'https://beacon.example.com';

/** An in-memory Keychain that survives "reinstalls", as the iOS Keychain does. */
function memoryStore(initial: Record<string, string> = {}, failDeletes = false) {
  const items = new Map(Object.entries(initial));
  const store: KeyValueStore = {
    getItem: async (key) => items.get(key) ?? null,
    setItem: async (key, value) => {
      items.set(key, value);
    },
    deleteItem: async (key) => {
      if (failDeletes) throw new Error('keychain locked');
      items.delete(key);
    },
  };
  return { store, items };
}

/** Storage that, unlike the Keychain, is deleted with the app. */
function memoryMarker(present: boolean, options: { failCreate?: boolean; failRead?: boolean } = {}) {
  const state = { present };
  const marker: InstallMarker = {
    exists: async () => {
      if (options.failRead === true) throw new Error('unreadable');
      return state.present;
    },
    create: async () => {
      if (options.failCreate === true) throw new Error('disk full');
      state.present = true;
    },
  };
  return { marker, state };
}

const keychainWithSession = () =>
  memoryStore({ [SERVER_URL_KEY]: SERVER, [SESSION_TOKEN_KEY]: serializeSessionToken(SERVER, 'previous-install-token') });

describe('clearSecretsAfterReinstall', () => {
  it('leaves everything alone when this installation has launched before', async () => {
    const { store, items } = keychainWithSession();
    expect(await clearSecretsAfterReinstall(store, memoryMarker(true).marker)).toBe('existing-install');
    expect(items.has(SESSION_TOKEN_KEY)).toBe(true);
  });

  it('on the first launch after a reinstall, deletes the token, keeps the server address and writes the marker', async () => {
    const { store, items } = keychainWithSession();
    const { marker, state } = memoryMarker(false);
    expect(await clearSecretsAfterReinstall(store, marker)).toBe('cleared');
    expect(items.has(SESSION_TOKEN_KEY)).toBe(false);
    expect(items.get(SERVER_URL_KEY)).toBe(SERVER);
    expect(state.present).toBe(true);
  });

  it('does not write the marker when a secret could not be deleted, so the next launch tries again', async () => {
    const { store } = memoryStore({ [SESSION_TOKEN_KEY]: 'x' }, true);
    const { marker, state } = memoryMarker(false);
    expect(await clearSecretsAfterReinstall(store, marker)).toBe('clear-failed');
    expect(state.present).toBe(false);
  });

  it('treats an unreadable marker as a reinstall', async () => {
    const { store, items } = keychainWithSession();
    expect(await clearSecretsAfterReinstall(store, memoryMarker(false, { failRead: true }).marker)).toBe('cleared');
    expect(items.has(SESSION_TOKEN_KEY)).toBe(false);
  });
});

describe('loadStoredSession', () => {
  it('returns the saved server and its token', async () => {
    const { store } = keychainWithSession();
    expect(await loadStoredSession(store, memoryMarker(true).marker)).toEqual({ serverUrl: SERVER, token: 'previous-install-token' });
  });

  it('returns no token after a reinstall', async () => {
    const { store } = keychainWithSession();
    expect(await loadStoredSession(store, memoryMarker(false).marker)).toEqual({ serverUrl: SERVER, token: null });
  });

  it('does not use a token that a failed clear left behind', async () => {
    const { store } = memoryStore({ [SERVER_URL_KEY]: SERVER, [SESSION_TOKEN_KEY]: serializeSessionToken(SERVER, 't') }, true);
    expect(await loadStoredSession(store, memoryMarker(false).marker)).toEqual({ serverUrl: SERVER, token: null });
  });

  it('survives unreadable storage', async () => {
    const failing: KeyValueStore = {
      getItem: async () => Promise.reject(new Error('Keystore key invalidated')),
      setItem: async () => {},
      deleteItem: async () => {},
    };
    expect(await loadStoredSession(failing, memoryMarker(true).marker)).toEqual({ serverUrl: null, token: null });
  });
});

describe('saveSessionToken', () => {
  it('stores the token with its server', async () => {
    const { store, items } = memoryStore();
    await saveSessionToken(store, memoryMarker(true).marker, SERVER, 'tok');
    expect(tokenForServer(items.get(SESSION_TOKEN_KEY) ?? null, SERVER)).toBe('tok');
  });

  it('writes a missing install marker first, so the next launch keeps the token', async () => {
    const { store } = memoryStore({ [SERVER_URL_KEY]: SERVER });
    const { marker, state } = memoryMarker(false);
    await saveSessionToken(store, marker, SERVER, 'tok');
    expect(state.present).toBe(true);
    expect(await loadStoredSession(store, marker)).toEqual({ serverUrl: SERVER, token: 'tok' });
  });

  it('still saves the token if the marker cannot be written', async () => {
    const { store, items } = memoryStore();
    await saveSessionToken(store, memoryMarker(false, { failCreate: true }).marker, SERVER, 'tok');
    expect(items.has(SESSION_TOKEN_KEY)).toBe(true);
  });
});

describe('clearSessionToken', () => {
  it('deletes the token', async () => {
    const { store, items } = keychainWithSession();
    expect(await clearSessionToken(store)).toBe('deleted');
    expect(items.has(SESSION_TOKEN_KEY)).toBe(false);
  });

  it('overwrites the token when the Keychain refuses to delete it, so the next launch cannot revive the session', async () => {
    const { store } = memoryStore({ [SERVER_URL_KEY]: SERVER, [SESSION_TOKEN_KEY]: serializeSessionToken(SERVER, 'ended') }, true);
    expect(await clearSessionToken(store)).toBe('overwritten');
    expect(await loadStoredSession(store, memoryMarker(true).marker)).toEqual({ serverUrl: SERVER, token: null });
  });

  it('reports when the token can be neither deleted nor overwritten', async () => {
    const stuck: KeyValueStore = {
      getItem: async () => null,
      setItem: async () => Promise.reject(new Error('keychain unavailable')),
      deleteItem: async () => Promise.reject(new Error('keychain unavailable')),
    };
    expect(await clearSessionToken(stuck)).toBe('failed');
  });
});

describe('tokenForServer', () => {
  it('only returns a token saved for the same server', () => {
    const saved = serializeSessionToken(SERVER, 'tok');
    expect(tokenForServer(saved, SERVER)).toBe('tok');
    expect(tokenForServer(saved, 'https://other.example.com')).toBeNull();
    expect(tokenForServer(saved, null)).toBeNull();
  });

  it('ignores missing, malformed and unversioned values', () => {
    expect(tokenForServer(null, SERVER)).toBeNull();
    expect(tokenForServer('raw-token', SERVER)).toBeNull();
    expect(tokenForServer(JSON.stringify({ server: SERVER, token: 'tok' }), SERVER)).toBeNull();
    expect(tokenForServer(JSON.stringify({ v: 1, server: SERVER, token: '' }), SERVER)).toBeNull();
  });
});

describe('createSerialQueue', () => {
  it('runs operations in order, even when an earlier one is slower or fails', async () => {
    const enqueue = createSerialQueue();
    const order: string[] = [];
    const slowDelete = enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push('delete');
      throw new Error('failed');
    });
    const save = enqueue(async () => {
      order.push('save');
      return 'saved';
    });
    await expect(slowDelete).rejects.toThrow('failed');
    await expect(save).resolves.toBe('saved');
    expect(order).toEqual(['delete', 'save']);
  });
});
