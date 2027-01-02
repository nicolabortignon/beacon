// Putting a new token in place of the session's, when the server rotates it for the same session
// (a password change), without React. Pure apart from the injected dependencies, so it can be
// unit-tested in Node.
//
// The server stopped accepting the old token when it answered, so the new one is put to use first,
// then stored. Requests already on their way with the old token may come back 401, and once the
// session uses the new token the reducer ignores answers about the old one. Stored first, there
// would be a moment (the Keychain write, queued behind any other) when such an answer ends the
// session the new token carries on. Either order loses the session the same way if the app is
// closed before the write, or the Keychain refuses it: the next launch asks to sign in.

export interface TokenReplacementDependencies {
  /**
   * The token the session uses now, null when signed out: it may have changed during the request.
   * Updated here as the new token is put to use, not on the next render, so whatever asks next (a
   * second change finishing at once) sees the new one.
   */
  readonly currentToken: { current: string | null };
  /** Puts the new token to use (the session reducer's `token-replaced`). */
  readonly swapToken: (previous: string, next: string) => void;
  /** Stores the token for the connected server, in the Keychain's queue. */
  readonly saveToken: (token: string) => Promise<void>;
}

/**
 * Replaces the session's `previous` token with `next`, resolving once it's stored. False, with
 * nothing used or stored, when the session no longer uses `previous` (it ended while the request
 * was on its way): a signed-out app keeps no token.
 */
export async function replaceSessionToken(previous: string, next: string, deps: TokenReplacementDependencies): Promise<boolean> {
  if (deps.currentToken.current !== previous) return false;
  deps.currentToken.current = next;
  deps.swapToken(previous, next);
  try {
    await deps.saveToken(next);
  } catch {
    // The Keychain refused it: signed in until the app is closed, then asked again (as at sign-in).
  }
  return true;
}
