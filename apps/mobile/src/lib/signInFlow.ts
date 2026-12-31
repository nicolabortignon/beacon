// Finishing a sign-in, without React: store the token only if the app is still connected to the
// server that issued it. Pure apart from the injected dependencies, so it can be unit-tested in Node.

import type { SignedIn } from './accountsApi';
import type { ApiResult } from './api';

export interface SignInCredentials {
  readonly email: string;
  readonly password: string;
}

export interface SignInDependencies {
  /** `POST /auth/login` on `server`. */
  readonly login: (server: string, credentials: SignInCredentials) => Promise<ApiResult<SignedIn>>;
  /** The server the app is connected to now, which may have changed during the request. */
  readonly currentServer: () => string | null;
  readonly saveToken: (server: string, token: string) => Promise<void>;
  /** Ends a session on the server; best effort. */
  readonly revoke: (server: string, token: string) => Promise<unknown>;
}

/**
 * Signs in to `server`. If the app connected to another server while the request was in flight,
 * the new session is ended on its server and never stored, and the result is `aborted`; otherwise
 * it would leave a token in the Keychain and a session on the server that nothing uses.
 */
export async function signInToServer(server: string, credentials: SignInCredentials, deps: SignInDependencies): Promise<ApiResult<SignedIn>> {
  const result = await deps.login(server, credentials);
  if (!result.ok) return result;
  if (deps.currentServer() !== server) {
    deps.revoke(server, result.data.token).catch(() => undefined);
    return { ok: false, error: { kind: 'aborted' } };
  }
  try {
    await deps.saveToken(server, result.data.token);
  } catch {
    // The Keychain refused the token: signed in until the app is closed, then asked again.
  }
  return result;
}
