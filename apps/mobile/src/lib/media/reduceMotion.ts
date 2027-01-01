// Whether the person has asked for less motion (Reduce Motion on iOS, Remove animations on Android),
// as one store for the whole app: a feed shows many images, and each would otherwise listen to the
// setting itself. Made from the platform's setting so it can be tested with a stand-in.

/** The part of AccessibilityInfo this needs. */
export interface MotionSetting {
  isReduceMotionEnabled(): Promise<boolean>;
  addEventListener(event: 'reduceMotionChanged', handler: (enabled: boolean) => void): { remove(): void };
}

export interface ReduceMotionStore {
  /** For useSyncExternalStore: listens while anyone does, and returns how to stop. */
  subscribe(listener: () => void): () => void;
  get(): boolean;
}

export function createReduceMotionStore(setting: MotionSetting): ReduceMotionStore {
  let enabled = false;
  const listeners = new Set<() => void>();
  let subscription: { remove(): void } | null = null;

  const set = (value: boolean) => {
    if (value === enabled) return;
    enabled = value;
    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (subscription === null) {
        subscription = setting.addEventListener('reduceMotionChanged', set);
        // If the setting can't be read, the motion stays.
        setting.isReduceMotionEnabled().then(set, () => undefined);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && subscription !== null) {
          subscription.remove();
          subscription = null;
        }
      };
    },
    get: () => enabled,
  };
}
