import type {RealtimeClient} from '@beacon/realtime';

/**
 * A tab hidden this long lets its connection go, and takes it up again when it's shown. The server
 * allows each person five sockets (tabs and a phone), so tabs left in the background don't keep
 * the ones in use from connecting. Within the server's ten-minute resume window the stream replays
 * what was missed; after it, `resync` has everything on screen refetched.
 */
export const HIDDEN_PAUSE_MS = 5 * 60_000;

/**
 * Looks after `client` for a browser tab: it pauses the connection while the tab has been hidden
 * for HIDDEN_PAUSE_MS and resumes it (from its cursor) when the tab is shown, and tries again at
 * once when the browser comes back online instead of waiting out the backoff. Returns a function
 * that stops watching.
 */
export function keepConnected(
  client: RealtimeClient,
  {hiddenMs = HIDDEN_PAUSE_MS}: {hiddenMs?: number} = {}
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let paused = false;

  const onVisibilityChange = () => {
    clearTimeout(timer);
    timer = undefined;
    if (document.visibilityState === 'hidden') {
      timer = setTimeout(() => {
        // A connection the session ended (or that was stopped) stays as it is.
        const status = client.status;
        if (status === 'connecting' || status === 'open' || status === 'reconnecting') {
          paused = true;
          client.stop();
        }
      }, hiddenMs);
    } else if (paused) {
      paused = false;
      client.start();
    }
  };
  const onOnline = () => client.reconnectNow();

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('online', onOnline);
  // A tab opened in the background starts out hidden.
  if (document.visibilityState === 'hidden') onVisibilityChange();

  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('online', onOnline);
  };
}
