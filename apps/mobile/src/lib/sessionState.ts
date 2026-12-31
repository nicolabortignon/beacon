// Session state transitions, without React or storage. Pure, so it can be unit-tested in Node.

export interface ServerConnection {
  /** Normalised origin, e.g. https://beacon.example.com */
  readonly url: string;
  /** Server version from /api/health, known once checked in this session. */
  readonly version?: string;
}

export interface SessionState {
  /** False until the stored server address has been read. */
  readonly ready: boolean;
  readonly server: ServerConnection | null;
  /** Placeholder until accounts and sessions exist (0.0.2): true after the sign-in form is sent. */
  readonly signedIn: boolean;
}

export type SessionAction =
  | { readonly type: 'loaded'; readonly url: string | null }
  | { readonly type: 'connected'; readonly server: ServerConnection }
  | { readonly type: 'signed-in' }
  | { readonly type: 'signed-out' };

export const initialSessionState: SessionState = { ready: false, server: null, signedIn: false };

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case 'loaded':
      // A server connected while storage was being read wins over the stored one.
      return { ...state, ready: true, server: state.server ?? (action.url === null ? null : { url: action.url }) };
    case 'connected': {
      // Another server means another account, so sign out; reconnecting to the same one keeps the session.
      const sameServer = state.server?.url === action.server.url;
      return { ...state, server: action.server, signedIn: sameServer && state.signedIn };
    }
    case 'signed-in':
      return state.server === null ? state : { ...state, signedIn: true };
    case 'signed-out':
      return { ...state, signedIn: false };
  }
}
