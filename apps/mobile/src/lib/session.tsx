import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { loadServerUrl, saveServerUrl } from './serverStore';

export interface ServerConnection {
  /** Normalised origin, e.g. https://beacon.example.com */
  readonly url: string;
  /** Server version from /api/health, known once checked in this session. */
  readonly version?: string;
}

interface Session {
  /** False until the stored server address has been read. */
  readonly ready: boolean;
  readonly server: ServerConnection | null;
  /** Placeholder until accounts and sessions exist (0.0.2): true after the sign-in form is sent. */
  readonly signedIn: boolean;
  connect(server: ServerConnection): Promise<void>;
  signIn(): void;
  signOut(): void;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [server, setServer] = useState<ServerConnection | null>(null);
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let active = true;
    loadServerUrl()
      .catch(() => null)
      .then((url) => {
        if (!active) return;
        if (url !== null) setServer({ url });
        setReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const connect = useCallback(async (next: ServerConnection) => {
    await saveServerUrl(next.url);
    setServer(next);
    setSignedIn(false);
  }, []);

  const value = useMemo<Session>(
    () => ({
      ready,
      server,
      signedIn,
      connect,
      signIn: () => setSignedIn(true),
      signOut: () => setSignedIn(false),
    }),
    [ready, server, signedIn, connect],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) throw new Error('useSession must be used inside <SessionProvider>');
  return session;
}

/** "beacon.example.com" or "192.168.1.103:8100", for display. */
export function displayHost(url: string): string {
  return url.replace(/^https?:\/\//, '');
}
