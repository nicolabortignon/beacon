// @vitest-environment jsdom
// Add people's matches (Bellatrix) against a stand-in server: only people who aren't in the chat,
// and the next page asked for by itself while a page offers nobody, once, until the pages run out.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ada, bo, cy, me } from '../../test/chatFixtures';
import { fakeServer } from '../../test/fakeServer';
import { useAddPeopleMatches } from './useAddPeopleMatches';

const inTheChat = new Set([me.id, ada.id, bo.id]);
const isInIt = (userId: string) => inTheChat.has(userId);

function setup() {
  const server = fakeServer();
  const hook = renderHook(() => useAddPeopleMatches(server.api, '', isInIt));
  // The first search waits for a timer, as typing does.
  act(() => vi.runOnlyPendingTimers());
  const pages = () => server.to('/users');
  const cursorOf = (index: number) => new URLSearchParams(pages()[index]!.path.split('?')[1]).get('cursor');
  return { ...server, hook, pages, cursorOf };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useAddPeopleMatches', () => {
  it('offers only people who aren’t in the chat', async () => {
    const { hook, pages } = setup();
    await pages()[0]!.answer(200, { items: [ada, cy], nextCursor: null });
    expect(hook.result.current.people.map((person) => person.id)).toEqual([cy.id]);
  });

  it('asks for the next page by itself while everyone on a page is in the chat', async () => {
    const { hook, pages, cursorOf } = setup();
    await pages()[0]!.answer(200, { items: [me, ada], nextCursor: 'c2' });
    expect(pages()).toHaveLength(2);
    expect(cursorOf(1)).toBe('c2');
    await pages()[1]!.answer(200, { items: [bo], nextCursor: 'c3' });
    expect(cursorOf(2)).toBe('c3');
    await pages()[2]!.answer(200, { items: [cy], nextCursor: 'c4' });
    // Someone shows: scrolling to the end asks for more from here.
    expect(hook.result.current.people.map((person) => person.id)).toEqual([cy.id]);
    expect(pages()).toHaveLength(3);
  });

  it('stops when the pages run out, with everyone listed in the chat', async () => {
    const { hook, pages } = setup();
    await pages()[0]!.answer(200, { items: [me, ada], nextCursor: 'c2' });
    await pages()[1]!.answer(200, { items: [bo], nextCursor: null });
    expect(pages()).toHaveLength(2);
    expect(hook.result.current.people).toEqual([]);
    expect(hook.result.current.directory).toMatchObject({ status: 'done', nextCursor: null, items: [me, ada, bo] });
  });

  it('asks for a next page once, however often it’s asked for before it answers', async () => {
    const { hook, pages } = setup();
    await pages()[0]!.answer(200, { items: [cy], nextCursor: 'c2' });
    // The end of the list reached twice from the same render, as a list can call it.
    const { loadMore } = hook.result.current;
    act(() => {
      loadMore();
      loadMore();
    });
    expect(pages()).toHaveLength(2);
    expect(pages()[1]!.signal.aborted).toBe(false);
    const dee = { ...cy, id: 'u-dee', displayName: 'Dee' };
    await pages()[1]!.answer(200, { items: [dee], nextCursor: null });
    expect(hook.result.current.people.map((person) => person.id)).toEqual([cy.id, dee.id]);
  });

  it('asks for the page that failed again', async () => {
    const { hook, pages, cursorOf } = setup();
    await pages()[0]!.answer(200, { items: [me, ada], nextCursor: 'c2' });
    await pages()[1]!.answer(503, { code: null, status: 503, title: 'Unavailable' });
    expect(hook.result.current.directory).toMatchObject({ status: 'error', request: 'load-more' });
    expect(pages()).toHaveLength(2);
    act(() => hook.result.current.retry());
    expect(cursorOf(2)).toBe('c2');
    await pages()[2]!.answer(200, { items: [cy], nextCursor: null });
    expect(hook.result.current.people.map((person) => person.id)).toEqual([cy.id]);
  });
});
