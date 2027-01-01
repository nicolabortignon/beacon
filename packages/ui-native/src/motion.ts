// Spectrum 2 motion for the kit's components (playbook §2.6): the curves and durations, and whether
// the person has asked for less motion. Tray, ProgressCircle and ProgressBar share these.

import { useEffect, useState } from 'react';
import { AccessibilityInfo, Easing, type EasingFunction } from 'react-native';

/** Entering: ease-out, about 220–250ms. */
export const ENTER_MOTION: { readonly duration: number; readonly easing: EasingFunction } = {
  duration: 250,
  easing: Easing.bezier(0, 0, 0.4, 1),
};

/** Leaving: sooner than entering, with ease-in. */
export const EXIT_MOTION: { readonly duration: number; readonly easing: EasingFunction } = {
  duration: 190,
  easing: Easing.bezier(0.5, 0, 1, 1),
};

/** Spectrum's ease-in-out, for things that move back and forth or loop. */
export const EASE_IN_OUT: EasingFunction = Easing.bezier(0.45, 0, 0.4, 1);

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
