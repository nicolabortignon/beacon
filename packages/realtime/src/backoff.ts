/** How long to wait before reconnecting. */
export interface BackoffOptions {
  /** The first delay's ceiling, in milliseconds. Default 1,000. */
  initialMs?: number;
  /** The longest delay, in milliseconds. Default 30,000. */
  maxMs?: number;
}

export const DEFAULT_BACKOFF = { initialMs: 1_000, maxMs: 30_000 } as const;

/**
 * The delay before reconnect attempt `attempt` (0 first): "full jitter", a random time up to
 * `initialMs × 2^attempt`, capped at `maxMs`, so clients that lost the server together (a restart)
 * don't all come back at once. `random` returns a number in [0, 1).
 */
export function backoffDelay(attempt: number, options: BackoffOptions = {}, random: () => number = Math.random): number {
  const initial = options.initialMs ?? DEFAULT_BACKOFF.initialMs;
  const max = options.maxMs ?? DEFAULT_BACKOFF.maxMs;
  const ceiling = Math.min(max, initial * 2 ** Math.min(attempt, 30));
  return Math.floor(random() * ceiling);
}
