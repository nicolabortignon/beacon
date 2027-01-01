// Small hooks the media components share.

import { useMemo, useSyncExternalStore } from 'react';
import { AccessibilityInfo } from 'react-native';
import { mediaRequest, type MediaRequest } from '@/lib/media/urls';
import { createReduceMotionStore } from '@/lib/media/reduceMotion';
import { useApi } from '@/lib/session';

/** One subscription to the setting for the whole app. */
const reduceMotion = createReduceMotionStore(AccessibilityInfo);

/** Whether the person has asked for less motion (Reduce Motion on iOS, Remove animations on Android). */
export function useReduceMotion(): boolean {
  return useSyncExternalStore(reduceMotion.subscribe, reduceMotion.get, () => false);
}

/**
 * An expo-image source for a media path on the connected server, with the session token as a
 * header; null for anything else, which is then never requested. The same object while the path
 * and session stay the same, so images aren't asked for again on every render.
 */
export function useMediaSource(path: string | null): MediaRequest | null {
  const api = useApi();
  return useMemo(() => (path === null ? null : mediaRequest(api, path)), [api, path]);
}
