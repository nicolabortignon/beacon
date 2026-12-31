// The connect screen's logic, without React: normalise the address, check the server, save it.
// Pure apart from the injected dependencies, so it can be unit-tested in Node.

import { normalizeServerUrl, type ServerCheckResult, type ServerHealth } from '@beacon/core';
import { serverCheckErrorMessage, serverUrlErrorMessage } from './messages';

export type ConnectOutcome =
  | { readonly kind: 'connected'; readonly url: string; readonly health: ServerHealth }
  | { readonly kind: 'error'; readonly message: string }
  /** The attempt was abandoned (address edited or screen closed) before it finished. */
  | { readonly kind: 'stale' };

export interface ConnectDependencies {
  readonly check: (url: string) => Promise<ServerCheckResult>;
  readonly save: (server: { url: string; version: string }) => Promise<void>;
  /** False once this attempt has been abandoned; an abandoned attempt never saves. */
  readonly isCurrent: () => boolean;
}

export async function connectToServer(address: string, deps: ConnectDependencies): Promise<ConnectOutcome> {
  const normalized = normalizeServerUrl(address);
  if (!normalized.ok) return { kind: 'error', message: serverUrlErrorMessage(normalized.error) };

  const result = await deps.check(normalized.url);
  // A late answer must not change the session: saving here could sign out someone who has moved on.
  if (!deps.isCurrent()) return { kind: 'stale' };
  if (!result.ok) return { kind: 'error', message: serverCheckErrorMessage(result.error) };

  try {
    await deps.save({ url: normalized.url, version: result.health.version });
  } catch {
    return { kind: 'error', message: "Couldn't save the server address on this device. Try again." };
  }
  if (!deps.isCurrent()) return { kind: 'stale' };
  return { kind: 'connected', url: normalized.url, health: result.health };
}
