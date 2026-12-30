import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import { loadServerUrl, saveServerUrl } from './serverStore';
import { initialSessionState, sessionReducer, type ServerConnection, type SessionState } from './sessionState';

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
    loadServerUrl()
      .catch(() => null)
      .then((url) => {
        if (active) dispatch({ type: 'loaded', url });
      });
    return () => {
      active = false;
    };
  }, []);

  const connect = useCallback(async (server: ServerConnection) => {
    await saveServerUrl(server.url);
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
