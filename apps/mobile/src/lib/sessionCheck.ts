// Confirming a stored session with the server, without React. Pure apart from the injected API
// client, so it can be unit-tested in Node.

import type { Session, User } from '@beacon/core';
import { getSession } from './accountsApi';
import type { ApiClient } from './api';
import type { SessionAction } from './sessionState';

export type SessionCheckOutcome =
  | { readonly kind: 'confirmed'; readonly user: User; readonly session: Session }
  /** The server no longer accepts the token (401): the person has to sign in again. */
  | { readonly kind: 'rejected' }
  /** Offline, timed out or a server error: nothing is known, so the session is kept. */
  | { readonly kind: 'unreachable' };

/** `GET /auth/session` with the session's token. */
export async function checkSession(api: ApiClient, signal?: AbortSignal): Promise<SessionCheckOutcome> {
  const result = await getSession(api, signal);
  if (result.ok) return { kind: 'confirmed', user: result.data.user, session: result.data.session };
  if (result.error.kind === 'http' && result.error.status === 401) return { kind: 'rejected' };
  return { kind: 'unreachable' };
}

/** The state change for a check of `token`. */
export function actionForCheck(token: string, outcome: SessionCheckOutcome): SessionAction {
  switch (outcome.kind) {
    case 'confirmed':
      return { type: 'check-succeeded', token, user: outcome.user, session: outcome.session };
    case 'rejected':
      return { type: 'unauthorized', token };
    case 'unreachable':
      return { type: 'check-unreachable', token };
  }
}

/**
 * True when the app comes back to the foreground: from the background, or from `inactive` (iOS:
 * Control Centre, an incoming call). The reducer throttles the checks this triggers.
 */
export function isForegroundTransition(previous: string | null, next: string): boolean {
  return next === 'active' && previous !== 'active';
}
