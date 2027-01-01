import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../api';
import { createViewReporter, viewReportOutcome, type ViewedPost, type ViewReportOutcome } from './views';

const ME = 'u-me';
const post = (n: number, authorId = 'u-other'): ViewedPost => ({ id: `p-${n}`, authorId });

function setup(outcomes: ViewReportOutcome[] = []) {
  const sent: string[][] = [];
  const send = vi.fn(async (postIds: readonly string[]) => {
    sent.push([...postIds]);
    return outcomes.shift() ?? 'sent';
  });
  const reporter = createViewReporter({ send });
  reporter.setViewer(ME, 'https://beacon.example.com');
  return { reporter, send, sent };
}

/** Lets the fake timers run and any send that resolves settle. */
async function wait(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('when a post counts as seen', () => {
  it('counts a post on screen for a second, and reports it with the next batch', async () => {
    const { reporter, sent } = setup();
    reporter.visible('feed', [post(1)]);
    await wait(999);
    reporter.visible('feed', [post(1), post(2)]);
    await wait(1);
    // Post 1 has been seen; batches go every 5 seconds.
    expect(sent).toEqual([]);
    await wait(5_000);
    expect(sent).toEqual([['p-1', 'p-2']]);
  });

  it('doesn’t count a post that leaves the screen before a second is up', async () => {
    const { reporter, sent } = setup();
    reporter.visible('feed', [post(1)]);
    await wait(600);
    reporter.visible('feed', []);
    await wait(10_000);
    expect(sent).toEqual([]);
  });

  it('keeps counting while any list shows the post', async () => {
    const { reporter, sent } = setup();
    reporter.visible('feed:half', [post(1)]);
    reporter.visible('feed:area', [post(1)]);
    await wait(500);
    reporter.visible('feed:half', []);
    await wait(500);
    await reporter.flush();
    expect(sent).toEqual([['p-1']]);
  });

  it('counts a post whose page opened straight away', async () => {
    const { reporter, sent } = setup();
    reporter.opened(post(7));
    await reporter.flush();
    expect(sent).toEqual([['p-7']]);
  });

  it('never reports the person’s own posts', async () => {
    const { reporter, sent } = setup();
    reporter.visible('feed', [post(1, ME), post(2)]);
    reporter.opened(post(3, ME));
    await wait(1_000);
    await reporter.flush();
    expect(sent).toEqual([['p-2']]);
  });

  it('reports each post once per session', async () => {
    const { reporter, sent } = setup();
    reporter.visible('feed', [post(1)]);
    await wait(1_000);
    await reporter.flush();
    reporter.visible('feed', []);
    reporter.visible('feed', [post(1)]);
    reporter.opened(post(1));
    await wait(10_000);
    expect(sent).toEqual([['p-1']]);
  });

  it('starts again for another person or server', async () => {
    const { reporter, sent } = setup();
    reporter.opened(post(1));
    await reporter.flush();
    reporter.setViewer('u-second', 'https://beacon.example.com');
    reporter.opened(post(1));
    await reporter.flush();
    expect(sent).toEqual([['p-1'], ['p-1']]);
  });

  it('waits until it knows who the person is, then counts what’s on screen', async () => {
    const sent: string[][] = [];
    const reporter = createViewReporter({
      send: async (ids) => {
        sent.push([...ids]);
        return 'sent';
      },
    });
    reporter.visible('feed', [post(1), post(2, ME)]);
    await wait(2_000);
    await reporter.flush();
    expect(sent).toEqual([]);
    reporter.setViewer(ME, 'https://beacon.example.com');
    await wait(1_000);
    await reporter.flush();
    expect(sent).toEqual([['p-1']]);
  });
});

describe('sending', () => {
  it('sends at most 50 posts per request', async () => {
    const { reporter, sent } = setup();
    for (let n = 1; n <= 60; n++) reporter.opened(post(n));
    await reporter.flush();
    expect(sent.map((batch) => batch.length)).toEqual([50, 10]);
  });

  it('sends straight away when asked, as when the app goes to the background', async () => {
    const { reporter, sent } = setup();
    reporter.opened(post(1));
    await reporter.flush();
    expect(sent).toEqual([['p-1']]);
    // Nothing left for the regular batch.
    await wait(5_000);
    expect(sent).toHaveLength(1);
  });

  it('tries a batch again later when it didn’t get through, and drops one the server refused', async () => {
    const { reporter, sent } = setup(['retry', 'sent']);
    reporter.opened(post(1));
    await reporter.flush();
    await wait(5_000);
    expect(sent).toEqual([['p-1'], ['p-1']]);

    const refused = setup(['drop']);
    refused.reporter.opened(post(2));
    await refused.reporter.flush();
    await wait(10_000);
    expect(refused.sent).toEqual([['p-2']]);
  });

  it('forgets what was waiting when the person signs out', async () => {
    const { reporter, sent } = setup();
    reporter.opened(post(1));
    reporter.setViewer(null, null);
    await wait(10_000);
    await reporter.flush();
    expect(sent).toEqual([]);
  });
});

describe('viewReportOutcome', () => {
  const http = (status: number): ApiResult<void> => ({
    ok: false,
    error: { kind: 'http', status, code: null, title: null, detail: null, fieldErrors: [], retryAfterSeconds: null },
  });

  it('keeps reports that didn’t get through for the next batch', () => {
    expect(viewReportOutcome({ ok: true, data: undefined })).toBe('sent');
    expect(viewReportOutcome({ ok: false, error: { kind: 'network' } })).toBe('retry');
    expect(viewReportOutcome({ ok: false, error: { kind: 'timeout' } })).toBe('retry');
    expect(viewReportOutcome(http(503))).toBe('retry');
    expect(viewReportOutcome(http(429))).toBe('retry');
  });

  it('drops reports the server refused, or that it answered oddly', () => {
    expect(viewReportOutcome(http(401))).toBe('drop');
    expect(viewReportOutcome(http(422))).toBe('drop');
    expect(viewReportOutcome({ ok: false, error: { kind: 'invalid-response', status: 200 } })).toBe('drop');
  });
});
