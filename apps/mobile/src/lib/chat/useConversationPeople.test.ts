// @vitest-environment jsdom
// A group conversation's people against a stand-in server: loaded on opening and on pull to refresh,
// and fetched again when the conversation changes (Bellatrix: `conversation.updated`, as the chat
// routing signals it), once per change, on resync, and when the reader is removed.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ada, bo, cy, groupConversation, me, member } from '../../test/chatFixtures';
import { fakeServer } from '../../test/fakeServer';
import { createChatSignals } from './signals';
import { useConversationPeople } from './useConversationPeople';

const notFound = { code: 'not_found', status: 404, title: 'Not found' };

function setup() {
  const server = fakeServer();
  const signals = createChatSignals();
  const hook = renderHook(() => useConversationPeople(server.api, 'k-2', signals));
  const fetches = () => server.to('/conversations/k-2/members');
  const names = () => {
    const { state } = hook.result.current;
    return state.status === 'loaded' ? state.members.map((person) => person.user.displayName) : state.status;
  };
  return { ...server, signals, hook, fetches, names };
}

afterEach(() => {
  cleanup();
});

describe('useConversationPeople', () => {
  it('loads everyone in it', async () => {
    const { hook, fetches, names } = setup();
    expect(hook.result.current.state.status).toBe('loading');
    await fetches()[0]!.answer(200, { items: [member(me, { role: 'admin' }), member(ada)] });
    expect(names()).toEqual(['Mo Reader', 'Ada Lovelace']);
  });

  it('fetches them again when the conversation changes, showing who was added and by whom', async () => {
    const { hook, signals, fetches } = setup();
    await fetches()[0]!.answer(200, { items: [member(me, { role: 'admin' }), member(ada)] });

    act(() => signals.emit({ type: 'updated', conversationId: 'k-8' }));
    expect(fetches()).toHaveLength(1);
    act(() => signals.emit({ type: 'updated', conversationId: 'k-2' }));
    expect(fetches()).toHaveLength(2);
    const added = member(bo, { history: 'shared', addedBy: me });
    await fetches()[1]!.answer(200, { items: [member(me, { role: 'admin' }), member(ada), added] });

    const { state } = hook.result.current;
    expect(state.status === 'loaded' ? state.members.at(-1) : null).toEqual(added);
  });

  it('fetches them once per change: the conversation fetched again afterwards changes nothing', async () => {
    const { signals, fetches } = setup();
    await fetches()[0]!.answer(200, { items: [member(me)] });
    // `conversation.updated` signals at once, and the thread's screen then fetches the conversation
    // again and passes it on: the people were already on their way.
    act(() => signals.emit({ type: 'updated', conversationId: 'k-2' }));
    act(() => signals.emit({ type: 'conversation', conversation: groupConversation() }));
    expect(fetches()).toHaveLength(2);
    expect(fetches()[1]!.signal.aborted).toBe(false);
  });

  it('fetches them again on resync, and when the reader is removed', async () => {
    const { hook, signals, fetches } = setup();
    await fetches()[0]!.answer(200, { items: [member(me)] });
    act(() => signals.emit({ type: 'resync' }));
    act(() => signals.emit({ type: 'removed', conversationId: 'k-8' }));
    act(() => signals.emit({ type: 'removed', conversationId: 'k-2' }));
    expect(fetches()).toHaveLength(3);
    // A newer fetch calls off the one before it, so an older answer can't land last.
    expect(fetches()[1]!.signal.aborted).toBe(true);
    await fetches()[2]!.answer(404, notFound);
    expect(hook.result.current.state).toMatchObject({ status: 'error', error: { code: 'not_found' } });
  });

  it('keeps the list when a quiet fetch fails for another reason', async () => {
    const { signals, fetches, names } = setup();
    await fetches()[0]!.answer(200, { items: [member(me), member(cy)] });
    act(() => signals.emit({ type: 'updated', conversationId: 'k-2' }));
    await fetches()[1]!.answer(503, { code: null, status: 503, title: 'Unavailable' });
    expect(names()).toEqual(['Mo Reader', 'Cy Twombly']);
  });

  it('refreshes on pull, and says why it couldn’t load', async () => {
    const { hook, fetches, names } = setup();
    await fetches()[0]!.answer(500, { status: 500, title: 'Oops' });
    expect(hook.result.current.state.status).toBe('error');

    let pulled: Promise<void> = Promise.resolve();
    act(() => {
      pulled = hook.result.current.refresh();
    });
    expect(hook.result.current.refreshing).toBe(true);
    await fetches()[1]!.answer(200, { items: [member(me)] });
    await act(() => pulled);
    expect(hook.result.current.refreshing).toBe(false);
    expect(names()).toEqual(['Mo Reader']);
  });

  it('stops listening, and calls off its fetch, once closed', async () => {
    const { hook, signals, fetches } = setup();
    hook.unmount();
    expect(fetches()[0]!.signal.aborted).toBe(true);
    signals.emit({ type: 'updated', conversationId: 'k-2' });
    expect(fetches()).toHaveLength(1);
  });
});
