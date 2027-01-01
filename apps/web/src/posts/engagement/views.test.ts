import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ApiProblemError} from '../../lib/http';
import {ViewReporter} from './views';

const id = (n: number) => `0190a5d3-0000-7000-c000-${String(n).padStart(12, '0')}`;

type Send = (postIds: string[], options: {keepalive: boolean}) => Promise<unknown>;

function reporter(send = vi.fn<Send>(async () => undefined)) {
  return {send, views: new ViewReporter(send)};
}

describe('ViewReporter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends the posts seen within five seconds as one report', () => {
    const {send, views} = reporter();

    views.report(id(1));
    vi.advanceTimersByTime(3000);
    views.report(id(2));
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith([id(1), id(2)], {keepalive: false});
  });

  it('reports each post once a session', () => {
    const {send, views} = reporter();

    views.report(id(1));
    vi.advanceTimersByTime(5000);
    views.report(id(1));
    views.report(id(2));
    views.report(id(2));
    vi.advanceTimersByTime(5000);

    expect(send.mock.calls.map(([ids]) => ids)).toEqual([[id(1)], [id(2)]]);
    expect(views.hasReported(id(1))).toBe(true);
  });

  it('sends at most 50 posts in a report', () => {
    const {send, views} = reporter();

    for (let n = 1; n <= 120; n++) views.report(id(n));
    vi.advanceTimersByTime(5000);

    expect(send.mock.calls.map(([ids]) => ids.length)).toEqual([50, 50, 20]);
  });

  it('sends what’s waiting straight away, to outlive the page, when the page is hidden', () => {
    const {send, views} = reporter();
    const stop = views.flushWhenHidden();
    views.report(id(1));

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(send).toHaveBeenCalledWith([id(1)], {keepalive: true});
    vi.advanceTimersByTime(5000);
    expect(send).toHaveBeenCalledTimes(1);
    stop();
  });

  it('sends nothing when nothing is waiting', () => {
    const {send, views} = reporter();

    views.flush();
    vi.advanceTimersByTime(10_000);

    expect(send).not.toHaveBeenCalled();
  });

  it('tries again later when a report doesn’t arrive, and gives up on refusals', async () => {
    const send = vi
      .fn<Send>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new ApiProblemError(400))
      .mockResolvedValue(undefined);
    const {views} = reporter(send);

    views.report(id(1));
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(1);
    // Later than usual after a failure.
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0]).toEqual([id(1)]);

    // Refused: not sent again.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('never sends again a report that fails after its session has ended', async () => {
    let fail: (error: unknown) => void = () => {};
    const send = vi
      .fn<Send>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          })
      )
      .mockResolvedValue(undefined);
    const {views} = reporter(send);
    views.report(id(1));
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(1);

    // Signed out while the report was on its way, which then doesn't arrive.
    views.stop();
    fail(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(120_000);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('waits longer once for each failed send, however many reports it took', async () => {
    const offline = new TypeError('Failed to fetch');
    const send = vi.fn<Send>();
    for (let call = 0; call < 6; call++) send.mockRejectedValueOnce(offline);
    send.mockResolvedValue(undefined);
    const {views} = reporter(send);
    // 120 posts: three reports to each send.
    for (let n = 1; n <= 120; n++) views.report(id(n));

    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(3);
    // Twice the usual wait after one failed send.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(send).toHaveBeenCalledTimes(6);
    // Four times after two: not more because each send took three reports.
    await vi.advanceTimersByTimeAsync(19_999);
    expect(send).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(9);
  });
});
