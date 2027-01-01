// @vitest-environment jsdom
// useReaction against stand-in API calls that each test answers when it chooses: the choice shows
// at once, requests go one at a time, and a failure goes back to the server's summary.

import type { ReactionSummary, ReactionType } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noReactionsFixture } from '../../test/fixtures';
import type { ApiClient, ApiResult } from '../api';
import { removeReaction, setReaction } from '../engagementApi';
import { localChangeKeys, localChanges } from '../live/localChanges';
import { forgetConfirmedReactions, useReaction } from './useReaction';

vi.mock('../engagementApi', () => ({ setReaction: vi.fn(), removeReaction: vi.fn() }));

const api = {} as ApiClient;

const summary = (counts: Partial<Record<ReactionType, number>> = {}, viewerReaction: ReactionType | null = null): ReactionSummary => {
  const all = { ...noReactionsFixture().counts, ...counts };
  return { counts: all, total: Object.values(all).reduce((sum, value) => sum + value, 0), viewerReaction };
};

/** Each call waits until the test answers it. */
function server() {
  const calls: { reaction: ReactionType | null; answer: (result: ApiResult<ReactionSummary>) => Promise<void> }[] = [];
  const pending = (reaction: ReactionType | null) =>
    new Promise<ApiResult<ReactionSummary>>((resolve) => {
      calls.push({ reaction, answer: (result) => act(async () => resolve(result)) });
    });
  vi.mocked(setReaction).mockImplementation((_api, _target, type) => pending(type));
  vi.mocked(removeReaction).mockImplementation(() => pending(null));
  return calls;
}

const networkError: ApiResult<ReactionSummary> = { ok: false, error: { kind: 'network' } };

/** `client` is the session's API client: a new one for each sign-in, server and signed-out state. */
function renderReaction(initial: ReactionSummary, client: ApiClient = api, id = 'p-1') {
  const onConfirmed = vi.fn();
  const onFailed = vi.fn();
  const hook = renderHook(
    (props: { summary: ReactionSummary }) => useReaction({ api: client, target: { kind: 'post', id }, summary: props.summary, onConfirmed, onFailed }),
    { initialProps: { summary: initial } },
  );
  return { hook, onConfirmed, onFailed, shown: () => hook.result.current.shown };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  forgetConfirmedReactions();
});

describe('useReaction', () => {
  it('shows a tap as Like at once, then the server’s summary', async () => {
    const calls = server();
    const { hook, shown, onConfirmed } = renderReaction(summary({ love: 1 }));
    act(() => hook.result.current.tap());
    expect(shown()).toEqual(summary({ like: 1, love: 1 }, 'like'));
    expect(calls.map((call) => call.reaction)).toEqual(['like']);
    await calls[0]!.answer({ ok: true, data: summary({ like: 4, love: 1 }, 'like') });
    expect(shown()).toEqual(summary({ like: 4, love: 1 }, 'like'));
    expect(onConfirmed).toHaveBeenCalledWith(summary({ like: 4, love: 1 }, 'like'));
  });

  it('removes the person’s reaction on a second tap', async () => {
    const calls = server();
    const { hook, shown } = renderReaction(summary({ celebrate: 2 }, 'celebrate'));
    act(() => hook.result.current.tap());
    expect(shown()).toEqual(summary({ celebrate: 1 }));
    expect(calls.map((call) => call.reaction)).toEqual([null]);
  });

  it('waits for each answer, then sends only the latest choice', async () => {
    const calls = server();
    const { hook, shown, onConfirmed } = renderReaction(summary());
    act(() => hook.result.current.tap());
    act(() => hook.result.current.tap());
    act(() => hook.result.current.choose('thanks'));
    expect(calls).toHaveLength(1);
    expect(shown()).toEqual(summary({ thanks: 1 }, 'thanks'));

    await calls[0]!.answer({ ok: true, data: summary({ like: 1 }, 'like') });
    // The first answer isn't the person's latest choice, so it isn't passed on yet.
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(calls.map((call) => call.reaction)).toEqual(['like', 'thanks']);
    await calls[1]!.answer({ ok: true, data: summary({ thanks: 1 }, 'thanks') });
    expect(shown()).toEqual(summary({ thanks: 1 }, 'thanks'));
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('goes back to the server’s summary and reports the error when sending fails', async () => {
    const calls = server();
    const { hook, shown, onFailed } = renderReaction(summary({ like: 3 }, 'like'));
    act(() => hook.result.current.choose('love'));
    expect(shown()).toEqual(summary({ like: 2, love: 1 }, 'love'));
    await calls[0]!.answer(networkError);
    expect(shown()).toEqual(summary({ like: 3 }, 'like'));
    expect(onFailed).toHaveBeenCalledWith({ kind: 'network' });
  });

  it('takes a reloaded summary when nothing is being sent', () => {
    server();
    const { hook, shown } = renderReaction(summary());
    hook.rerender({ summary: summary({ sad: 2 }, 'sad') });
    expect(shown()).toEqual(summary({ sad: 2 }, 'sad'));
  });

  describe('a reload asked for before the person’s reaction was confirmed', () => {
    it('doesn’t undo it, and puts the confirmed summary back where the reload went', async () => {
      const calls = server();
      const { hook, shown, onConfirmed } = renderReaction(summary({ like: 2 }));
      act(() => hook.result.current.choose('love'));
      await calls[0]!.answer({ ok: true, data: summary({ like: 2, love: 1 }, 'love') });
      onConfirmed.mockClear();
      hook.rerender({ summary: summary({ like: 2 }) });
      expect(shown()).toEqual(summary({ like: 2, love: 1 }, 'love'));
      expect(onConfirmed).toHaveBeenCalledWith(summary({ like: 2, love: 1 }, 'love'));
    });

    it('doesn’t come back when the post is shown again, such as a card scrolled back into view', async () => {
      const calls = server();
      const first = renderReaction(summary());
      act(() => first.hook.result.current.choose('thanks'));
      await calls[0]!.answer({ ok: true, data: summary({ thanks: 1 }, 'thanks') });
      first.hook.unmount();
      const again = renderReaction(summary());
      expect(again.shown()).toEqual(summary({ thanks: 1 }, 'thanks'));
      expect(again.onConfirmed).toHaveBeenCalledWith(summary({ thanks: 1 }, 'thanks'));
    });
  });

  it('keeps confirmed reactions to the session: after signing out, another person doesn’t get them', async () => {
    const calls = server();
    const first = renderReaction(summary({ like: 2 }), { ...api } as ApiClient);
    act(() => first.hook.result.current.choose('love'));
    await calls[0]!.answer({ ok: true, data: summary({ like: 2, love: 1 }, 'love') });
    first.hook.unmount();

    const other = renderReaction(summary({ like: 2 }), { ...api } as ApiClient);
    expect(other.shown()).toEqual(summary({ like: 2 }));
    expect(other.onConfirmed).not.toHaveBeenCalled();
    other.hook.rerender({ summary: summary({ like: 3 }) });
    expect(other.shown()).toEqual(summary({ like: 3 }));
  });

  it('follows a reaction confirmed on another screen showing the same post', async () => {
    const calls = server();
    const card = renderReaction(summary());
    const screen = renderReaction(summary());
    act(() => card.hook.result.current.choose('like'));
    await calls[0]!.answer({ ok: true, data: summary({ like: 1 }, 'like') });
    act(() => screen.hook.result.current.choose('love'));
    await calls[1]!.answer({ ok: true, data: summary({ love: 1 }, 'love') });
    // The post screen's answer reaches the card through the app's event bus.
    card.hook.rerender({ summary: summary({ love: 1 }, 'love') });
    expect(card.shown()).toEqual(summary({ love: 1 }, 'love'));
  });
});

// Posts of their own: other tests leave requests for post p-1 that never settle.
describe('useReaction, as the reader’s own change', () => {
  it('holds live counts back until the latest choice has been answered', async () => {
    const calls = server();
    const { hook, onConfirmed } = renderReaction(summary(), api, 'p-live');
    const key = localChangeKeys.reaction('post', 'p-live');
    act(() => hook.result.current.tap());
    expect(localChanges.has(key)).toBe(true);
    // A change of mind while the first is out is sent after it, as the same change.
    act(() => hook.result.current.choose('love'));
    await calls[0]!.answer({ ok: true, data: summary({ like: 1 }, 'like') });
    expect(localChanges.has(key)).toBe(true);
    await calls[1]!.answer({ ok: true, data: summary({ love: 1 }, 'love') });
    expect(localChanges.has(key)).toBe(false);
    expect(onConfirmed).toHaveBeenLastCalledWith(summary({ love: 1 }, 'love'));
  });

  it('lets them through once sending fails', async () => {
    const calls = server();
    const { hook } = renderReaction(summary(), api, 'p-failing');
    act(() => hook.result.current.tap());
    await calls[0]!.answer(networkError);
    expect(localChanges.has(localChangeKeys.reaction('post', 'p-failing'))).toBe(false);
  });
});

