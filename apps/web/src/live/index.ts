// Live updates on the web (Alioth): the app frame's connection to Beacon's realtime stream
// (Aldebaran) and what features use of it. See LiveUpdates.tsx and routing.ts.
export {
  LIVE_FALLBACK_POLL_MS,
  useIsLive,
  useLiveEvent,
  useLivePollInterval,
  useLiveResync,
  useLiveStatus
} from './context';
export {LiveUpdates} from './LiveUpdates';
