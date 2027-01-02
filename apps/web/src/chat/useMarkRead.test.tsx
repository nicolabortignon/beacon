import type {Conversation, UnreadCounts} from '@beacon/core';
import {type QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook} from '@testing-library/react';
import type {ReactNode} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {chatKeys} from '../lib/chat';
import {notificationKeys} from '../lib/notifications';
import {createQueryClient} from '../lib/queryClient';
import {conversationId, directFixture, messageId} from '../test/chatFixtures';
import {json, type MockApi, mockApi} from '../test/mockApi';
import {MARK_READ_INTERVAL_MS, type MarkReadTarget, useMarkRead} from './useMarkRead';

const READ = 'POST /api/v1/conversations/:id/read';
const id = conversationId(1);

let queryClient: QueryClient;
let api: MockApi;

beforeEach(() => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
  api = mockApi({routes: {[READ]: () => json({notifications: 2, chat: 0})}});
  queryClient = createQueryClient({maxRetries: 0});
  queryClient.setQueryData(chatKeys.conversation(id), directFixture(1, {unreadCount: 3}));
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', {value: 'visible', configurable: true});
});

function wrapper({children}: {children: ReactNode}) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const theirs = (n: number) => ({id: messageId(n), isOwn: false});

function renderMarkRead(target: MarkReadTarget) {
  return renderHook((props: MarkReadTarget) => useMarkRead(id, props), {
    wrapper,
    initialProps: target
  });
}

const marked = () => api.calls(READ).map(call => (call.body as {upTo: string}).upTo);

describe('useMarkRead', () => {
  it('marks an opened conversation read up to its newest message, and takes the counts', async () => {
    renderMarkRead({newest: theirs(5), lastReadMessageId: messageId(2)});

    await vi.waitFor(() => expect(marked()).toEqual([messageId(5)]));
    expect(api.calls(READ)[0]?.params.id).toBe(id);
    await vi.waitFor(() =>
      expect(queryClient.getQueryData<UnreadCounts>(notificationKeys.unreadCounts())).toEqual({
        notifications: 2,
        chat: 0
      })
    );
    expect(queryClient.getQueryData<Conversation>(chatKeys.conversation(id))).toMatchObject({
      unreadCount: 0,
      lastReadMessageId: messageId(5)
    });
  });

  it('marks at most once a second, then the newest', async () => {
    const {rerender} = renderMarkRead({newest: theirs(5), lastReadMessageId: messageId(2)});
    // The answer arrives without the clock moving.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(marked()).toEqual([messageId(5)]);

    rerender({newest: theirs(6), lastReadMessageId: messageId(5)});
    rerender({newest: theirs(7), lastReadMessageId: messageId(5)});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MARK_READ_INTERVAL_MS - 100);
    });
    expect(marked()).toEqual([messageId(5)]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(marked()).toEqual([messageId(5), messageId(7)]);
  });

  it('leaves what’s read, and the reader’s own newest message, alone', async () => {
    const {rerender} = renderMarkRead({newest: theirs(2), lastReadMessageId: messageId(2)});
    rerender({newest: {id: messageId(3), isOwn: true}, lastReadMessageId: messageId(2)});
    rerender({newest: undefined, lastReadMessageId: null});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MARK_READ_INTERVAL_MS * 2);
    });
    expect(marked()).toEqual([]);
  });

  it('waits while the tab is hidden, and marks when it’s back', async () => {
    Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true});
    renderMarkRead({newest: theirs(5), lastReadMessageId: messageId(2)});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MARK_READ_INTERVAL_MS * 2);
    });
    expect(marked()).toEqual([]);

    Object.defineProperty(document, 'visibilityState', {value: 'visible', configurable: true});
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await vi.waitFor(() => expect(marked()).toEqual([messageId(5)]));
  });

  it('sends a waiting mark at once on leaving', async () => {
    const {rerender, unmount} = renderMarkRead({
      newest: theirs(5),
      lastReadMessageId: messageId(2)
    });
    await vi.waitFor(() => expect(marked()).toEqual([messageId(5)]));
    rerender({newest: theirs(6), lastReadMessageId: messageId(5)});

    unmount();

    await vi.waitFor(() => expect(marked()).toEqual([messageId(5), messageId(6)]));
  });

  it('marks again later when marking failed', async () => {
    api.on(READ, () => json({}, {status: 503}));
    const {rerender} = renderMarkRead({newest: theirs(5), lastReadMessageId: messageId(2)});
    await vi.waitFor(() => expect(marked()).toEqual([messageId(5)]));
    api.on(READ, () => json({notifications: 0, chat: 0}));

    rerender({newest: theirs(6), lastReadMessageId: messageId(2)});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MARK_READ_INTERVAL_MS);
    });

    expect(marked()).toEqual([messageId(5), messageId(6)]);
  });
});
