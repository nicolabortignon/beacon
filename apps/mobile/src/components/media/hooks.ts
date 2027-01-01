// Small hooks the media components share.

import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { mediaRequest, type MediaRequest } from '@/lib/media/urls';
import { useApi } from '@/lib/session';

/** Whether the person has asked for less motion (Reduce Motion on iOS, Remove animations on Android). */
export function useReduceMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    let current = true;
    AccessibilityInfo.isReduceMotionEnabled().then(
      (enabled) => {
        if (current) setReduceMotion(enabled);
      },
      // If the setting can't be read, keep the motion.
      () => undefined,
    );
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      current = false;
      subscription.remove();
    };
  }, []);
  return reduceMotion;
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
