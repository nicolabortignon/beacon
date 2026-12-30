import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import { installMarker } from './installMarker';
import { secureStore } from './secureStore';
import { initialSessionState, sessionReducer, type ServerConnection, type SessionState } from './sessionState';
import { SERVER_URL_KEY, loadStoredSession } from './storedSession';

export type { ServerConnection } from './sessionState';

interface Session extends SessionState {
  connect(server: ServerConnection): Promise<void>;
  signIn(): void;
  signOut(): void;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(sessionReducer, initialSessionState);

  useEffect(() => {
    let active = true;
    loadStoredSession(secureStore, installMarker).then(({ serverUrl }) => {
      if (active) dispatch({ type: 'loaded', url: serverUrl });
    });
    return () => {
      active = false;
    };
  }, []);

  const connect = useCallback(async (server: ServerConnection) => {
    await secureStore.setItem(SERVER_URL_KEY, server.url);
    dispatch({ type: 'connected', server });
  }, []);

  const value = useMemo<Session>(
    () => ({
      ...state,
      connect,
      signIn: () => dispatch({ type: 'signed-in' }),
      signOut: () => dispatch({ type: 'signed-out' }),
    }),
    [state, connect],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) throw new Error('useSession must be used inside <SessionProvider>');
  return session;
}
