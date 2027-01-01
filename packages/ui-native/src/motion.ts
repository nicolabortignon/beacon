// Spectrum 2 motion for the kit's components (playbook §2.6): the curves and durations, whether the
// person has asked for less motion, and a looping value for progress indicators.

import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, type EasingFunction } from 'react-native';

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

/**
 * A value that goes from 0 to 1 every `durationMs` (linearly unless `easing` says otherwise) and
 * starts again, on the native driver, so it keeps going while JavaScript is busy loading what the
 * indicator is waiting for. Stopped while `running` is false and when the component goes.
 */
export function useAnimationLoop(durationMs: number, running = true, easing: EasingFunction = Easing.linear): Animated.Value {
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!running) return;
    value.setValue(0);
    const loop = Animated.loop(Animated.timing(value, { toValue: 1, duration: durationMs, easing, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [value, durationMs, running, easing]);
  return value;
}
