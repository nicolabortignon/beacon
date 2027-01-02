// Marking a conversation read while it's on screen, at most once a second (the server allows 300 a
// minute per person, and asks clients to keep to one a second per conversation). The first mark goes
// at once; marks while one is on its way or within the second wait, and only the newest of them is
// sent when the second is up. Pure apart from the injected send and clock, so it can be unit-tested
// in Node.

import { isNewerId } from './model';

export const MARK_READ_INTERVAL_MS = 1000;

export interface ReadMarker {
  /** Marks read up to and including `upTo` (a message's id), unless it's marked or on its way already. */
  mark(upTo: string): void;
  /** Stops: a mark still waiting isn't sent. */
  stop(): void;
}

export interface ReadMarkerOptions {
  /** Sends the mark; resolves true once the server has it. */
  readonly send: (upTo: string) => Promise<boolean>;
  /** The conversation's last read message, as the server said: nothing up to it is sent. */
  readonly lastRead: string | null;
  readonly intervalMs?: number;
  readonly now?: () => number;
}

export function createReadMarker({ send, lastRead, intervalMs = MARK_READ_INTERVAL_MS, now = Date.now }: ReadMarkerOptions): ReadMarker {
  let marked = lastRead;
  let sending: string | null = null;
  let waiting: string | null = null;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const newest = () => [marked, sending, waiting].reduce<string | null>((top, id) => (id !== null && isNewerId(id, top) ? id : top), null);

  function schedule() {
    if (stopped || timer !== null || sending !== null || waiting === null) return;
    const wait = lastSentAt + intervalMs - now();
    if (wait <= 0) flush();
    else timer = setTimeout(flush, wait);
  }

  function flush() {
    timer = null;
    if (stopped || waiting === null) return;
    const upTo = waiting;
    waiting = null;
    sending = upTo;
    lastSentAt = now();
    void send(upTo).then((ok) => {
      sending = null;
      if (ok && isNewerId(upTo, marked)) marked = upTo;
      schedule();
    });
  }

  return {
    mark(upTo) {
      if (stopped || !isNewerId(upTo, newest())) return;
      waiting = upTo;
      schedule();
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      waiting = null;
    },
  };
}
