import {ApiError} from '@beacon/api';
import {SEEN_LIMITS} from '@beacon/core';
import {engagementApi} from '../../lib/engagementApi';

type Send = (postIds: string[], options: {keepalive: boolean}) => Promise<unknown>;

/** The longest wait before trying again after failed reports. */
const MAX_RETRY_MS = 60_000;

/**
 * Tells the server which posts the reader has seen (`POST /post-views`): each post once a session,
 * batched every five seconds, at most 50 to a report, and straight away, with `keepalive`, when
 * the page is hidden. Reports that don't arrive go again later; refused ones don't.
 */
export class ViewReporter {
  private readonly reported = new Set<string>();
  private readonly waiting = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Sends in a row that didn't arrive: each waits twice as long as the last. */
  private failures = 0;
  private sends = 0;
  private lastFailedSend = 0;
  /** Its session is over: nothing goes again, not even a report that was on its way. */
  private stopped = false;
  private readonly send: Send;

  constructor(send: Send = (postIds, options) => engagementApi.reportViews(postIds, options)) {
    this.send = send;
  }

  /** Counts `postId` as seen, once a session. */
  report(postId: string): void {
    if (this.reported.has(postId)) return;
    this.reported.add(postId);
    this.waiting.add(postId);
    this.schedule();
  }

  hasReported(postId: string): boolean {
    return this.reported.has(postId);
  }

  /** Sends the waiting posts now. */
  flush({keepalive = false}: {keepalive?: boolean} = {}): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.waiting.size === 0) return;
    const postIds = [...this.waiting];
    this.waiting.clear();
    const send = ++this.sends;
    for (let start = 0; start < postIds.length; start += SEEN_LIMITS.maxPostIds) {
      const batch = postIds.slice(start, start + SEEN_LIMITS.maxPostIds);
      this.send(batch, {keepalive}).then(
        () => {
          this.failures = 0;
        },
        (error: unknown) => this.retry(batch, error, send)
      );
    }
  }

  /** Sends what's waiting as the page is hidden or left. Returns a function that stops it. */
  flushWhenHidden(): () => void {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') this.flush({keepalive: true});
    };
    const onPageHide = () => this.flush({keepalive: true});
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }

  /** Drops what's waiting: the session it belonged to is over. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.waiting.clear();
  }

  private schedule(): void {
    if (this.timer !== undefined) return;
    const delay = Math.min(SEEN_LIMITS.flushMs * 2 ** this.failures, MAX_RETRY_MS);
    this.timer = setTimeout(() => this.flush(), delay);
  }

  private retry(batch: string[], error: unknown, send: number): void {
    // Sent again, it would go with whoever's session came next.
    if (this.stopped) return;
    // A refusal won't change; no answer, a rate limit or a server error may.
    if (error instanceof ApiError && error.status < 500 && error.status !== 429) return;
    // Once for each send, however many reports it took.
    if (this.lastFailedSend !== send) {
      this.lastFailedSend = send;
      this.failures += 1;
    }
    for (const postId of batch) this.waiting.add(postId);
    this.schedule();
  }
}
