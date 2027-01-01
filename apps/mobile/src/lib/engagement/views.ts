// Reporting which posts the person has seen (the plan's "Seen by"), without React: a post counts once
// at least half of it has been on screen for a second (lists tell the reporter what's showing), or
// when its page opens. Reports go in batches of up to 50: every 5 seconds, and straight away when the
// app goes to the background. The person's own posts are never reported, and each post is reported
// once per session: per person and server, for as long as the app runs. Pure apart from timers,
// which tests replace, so it runs in Node.

import { SEEN_LIMITS } from '@beacon/core';
import type { ApiResult } from '../api';

export interface ViewedPost {
  readonly id: string;
  readonly authorId: string;
}

/** What became of a batch: sent, worth sending again later, or refused (never sent again). */
export type ViewReportOutcome = 'sent' | 'retry' | 'drop';

export interface ViewReporterOptions {
  /** Sends one batch of at most `maxBatch` post IDs. */
  readonly send: (postIds: readonly string[]) => Promise<ViewReportOutcome>;
  readonly visibleMs?: number;
  readonly flushMs?: number;
  readonly maxBatch?: number;
}

export interface ViewReporter {
  /**
   * Who is signed in, and to which server. Reports wait while the person isn't known, and everything
   * starts again for another person or server; null (signed out) drops what was waiting.
   */
  setViewer(userId: string | null, server: string | null): void;
  /** The posts at least half on screen in one list (`source`), replacing what that list said before. */
  visible(source: string, posts: readonly ViewedPost[]): void;
  /** A list went away. */
  clear(source: string): void;
  /** A post whose page opened: it counts straight away. */
  opened(post: ViewedPost): void;
  /** Sends what's waiting now, as when the app goes to the background. */
  flush(): Promise<void>;
}

/** How a `POST /post-views` answer is taken: reports that didn't get through wait for the next batch. */
export function viewReportOutcome(result: ApiResult<void>): ViewReportOutcome {
  if (result.ok) return 'sent';
  const { error } = result;
  switch (error.kind) {
    case 'network':
    case 'timeout':
    case 'aborted':
      return 'retry';
    case 'invalid-response':
      return 'drop';
    case 'http':
      return error.status >= 500 || error.status === 429 ? 'retry' : 'drop';
  }
}

export function createViewReporter(options: ViewReporterOptions): ViewReporter {
  const visibleMs = options.visibleMs ?? SEEN_LIMITS.visibleMs;
  const flushMs = options.flushMs ?? SEEN_LIMITS.flushMs;
  const maxBatch = options.maxBatch ?? SEEN_LIMITS.maxPostIds;

  let viewer: string | null = null;
  let session: string | null = null;
  /** What each list shows now. */
  const sources = new Map<string, Map<string, ViewedPost>>();
  /** Posts whose page opened before the person was known. */
  const opened = new Map<string, ViewedPost>();
  /** A second's countdown for each post on screen. */
  const countdowns = new Map<string, ReturnType<typeof setTimeout>>();
  /** Reported, or waiting to be, in this session. */
  let reported = new Set<string>();
  let queue: string[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let sending: Promise<void> | null = null;

  const onScreen = (): Map<string, ViewedPost> => {
    const union = new Map<string, ViewedPost>();
    for (const posts of sources.values()) for (const [id, post] of posts) union.set(id, post);
    return union;
  };

  const counts = (post: ViewedPost) => viewer !== null && post.authorId !== viewer && !reported.has(post.id);

  function scheduleFlush() {
    if (flushTimer === null && queue.length > 0) flushTimer = setTimeout(() => void flush(), flushMs);
  }

  function seen(post: ViewedPost) {
    if (!counts(post)) return;
    reported.add(post.id);
    queue.push(post.id);
    scheduleFlush();
  }

  /** Starts countdowns for posts newly on screen, and stops those of posts that left. */
  function evaluate() {
    const showing = onScreen();
    for (const [id, timer] of countdowns) {
      if (showing.has(id)) continue;
      clearTimeout(timer);
      countdowns.delete(id);
    }
    if (viewer === null) return;
    for (const post of opened.values()) seen(post);
    opened.clear();
    for (const [id, post] of showing) {
      if (countdowns.has(id) || !counts(post)) continue;
      countdowns.set(
        id,
        setTimeout(() => {
          countdowns.delete(id);
          const still = onScreen().get(id);
          if (still !== undefined) seen(still);
        }, visibleMs),
      );
    }
  }

  function reset() {
    for (const timer of countdowns.values()) clearTimeout(timer);
    countdowns.clear();
    if (flushTimer !== null) clearTimeout(flushTimer);
    flushTimer = null;
    reported = new Set();
    queue = [];
    opened.clear();
  }

  async function sendQueue() {
    while (queue.length > 0 && viewer !== null) {
      const batch = queue.slice(0, maxBatch);
      const batchSession = session;
      queue = queue.slice(batch.length);
      const outcome = await options.send(batch);
      // Signed out or someone else signed in meanwhile: this session's reports are gone.
      if (session !== batchSession) return;
      if (outcome === 'retry') {
        queue = [...batch, ...queue];
        break;
      }
    }
    scheduleFlush();
  }

  function flush(): Promise<void> {
    if (flushTimer !== null) clearTimeout(flushTimer);
    flushTimer = null;
    if (sending !== null) return sending;
    if (viewer === null || queue.length === 0) return Promise.resolve();
    sending = sendQueue().finally(() => {
      sending = null;
    });
    return sending;
  }

  return {
    setViewer(userId, server) {
      const next = userId === null || server === null ? null : `${server}|${userId}`;
      if (next === session) return;
      reset();
      session = next;
      viewer = next === null ? null : userId;
      evaluate();
    },
    visible(source, posts) {
      sources.set(source, new Map(posts.map((post) => [post.id, post])));
      evaluate();
    },
    clear(source) {
      if (sources.delete(source)) evaluate();
    },
    opened(post) {
      if (viewer === null) opened.set(post.id, post);
      else seen(post);
    },
    flush,
  };
}
