// @vitest-environment jsdom
// The pending announcements hooks against a stand-in server, with React Native's AppState and Expo
// Router's focus effect small stand-ins that each test moves.

import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPANY_GROUP, announcementFixture, pendingFixture } from '../test/announcementFixtures';
import { fakeServer } from '../test/fakeServer';
import { PENDING_ANNOUNCEMENTS_REFRESH_MS, createAnnouncementsStore, mayListAnnouncements } from './announcements';
import { LIVE_FALLBACK_POLL_MS, LiveContext } from './live/context';
import { useAnnouncementsSnapshot, usePendingAnnouncements, usePendingAnnouncementsUpdates, type AcknowledgeOutcome } from './usePendingAnnouncements';

const app = vi.hoisted(() => ({ state: 'active', listeners: new Set<(next: string) => void>() }));
/** Screens the hook is focused on; `refocus()` blurs and focuses them again, as coming back to Home does. */
const focus = vi.hoisted(() => ({ screens: new Set<() => void>() }));

vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return app.state;
    },
    addEventListener: (_type: 'change', listener: (next: string) => void) => {
      app.listeners.add(listener);
      return { remove: () => app.listeners.delete(listener) };
    },
  },
}));

vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    useFocusEffect(effect: () => undefined | (() => void)) {
      const [visit, setVisit] = React.useState(0);
      React.useEffect(() => {
        const refocus = () => setVisit((count) => count + 1);
        focus.screens.add(refocus);
        return () => {
          focus.screens.delete(refocus);
        };
      }, []);
      React.useEffect(() => effect(), [effect, visit]);
    },
  };
});

function moveApp(next: 'active' | 'inactive' | 'background') {
  app.state = next;
  act(() => {
    for (const listener of app.listeners) listener(next);
  });
}

function refocus() {
  act(() => {
    for (const screen of focus.screens) screen();
  });
}

const first = announcementFixture(2);
const second = announcementFixture(1, { requiresAcknowledgement: false });

function setup({ live = false }: { live?: boolean } = {}) {
  const server = fakeServer();
  const store = createAnnouncementsStore();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(LiveContext.Provider, { value: { client: null, status: live ? 'open' : 'idle' } }, children);
  const hook = renderHook(
    () => {
      usePendingAnnouncementsUpdates(server.api, store);
      return usePendingAnnouncements(server.api, store);
    },
    { wrapper },
  );
  const pending = () => server.to('/announcements/pending');
  const acknowledgements = (id: string) => server.to(`/announcements/${id}/acknowledge`);
  const ids = () => hook.result.current.items.map((item) => item.id);
  return { ...server, store, hook, pending, acknowledgements, ids };
}

beforeEach(() => {
  app.state = 'active';
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('usePendingAnnouncementsUpdates', () => {
  it('fetches the pending list at once, and shows it, newest first', async () => {
    const { pending, hook, ids } = setup();
    expect(hook.result.current.items).toEqual([]);
    await pending()[0]!.answer(200, pendingFixture([first, second]));
    expect(ids()).toEqual([first.id, second.id]);
  });

  it('checks every minute while the app is in the foreground, and not in the background', async () => {
    const { pending } = setup();
    await pending()[0]!.answer(200, pendingFixture([first]));
    act(() => vi.advanceTimersByTime(PENDING_ANNOUNCEMENTS_REFRESH_MS));
    expect(pending()).toHaveLength(2);
    await pending()[1]!.answer(200, pendingFixture([first]));
    moveApp('background');
    act(() => vi.advanceTimersByTime(PENDING_ANNOUNCEMENTS_REFRESH_MS));
    expect(pending()).toHaveLength(2);
  });

  it('checks every five minutes instead while the realtime stream is live', async () => {
    const { pending } = setup({ live: true });
    await pending()[0]!.answer(200, pendingFixture([first]));
    act(() => vi.advanceTimersByTime(PENDING_ANNOUNCEMENTS_REFRESH_MS));
    expect(pending()).toHaveLength(1);
    act(() => vi.advanceTimersByTime(LIVE_FALLBACK_POLL_MS - PENDING_ANNOUNCEMENTS_REFRESH_MS));
    expect(pending()).toHaveLength(2);
  });

  it('checks when the app comes back to the foreground, and when Home comes back into view', async () => {
    const { pending } = setup();
    await pending()[0]!.answer(200, pendingFixture([first]));
    // Only inactive (the app switcher, a system alert) is too brief to matter.
    moveApp('inactive');
    moveApp('active');
    expect(pending()).toHaveLength(1);
    moveApp('background');
    moveApp('active');
    expect(pending()).toHaveLength(2);
    await pending()[1]!.answer(200, pendingFixture([first]));
    refocus();
    expect(pending()).toHaveLength(3);
  });

  it('checks again when invalidated, cancelling a check still on its way', async () => {
    const { pending, store, ids } = setup();
    act(() => store.invalidate());
    expect(pending()).toHaveLength(2);
    expect(pending()[0]!.signal.aborted).toBe(true);
    await pending()[1]!.answer(200, pendingFixture([second]));
    expect(ids()).toEqual([second.id]);
  });

  it('keeps what it had when a check fails', async () => {
    const { pending, ids } = setup();
    await pending()[0]!.answer(200, pendingFixture([first]));
    refocus();
    await pending()[1]!.answer(503);
    expect(ids()).toEqual([first.id]);
  });

  it('finds the company group once, for a reader who may publish, when no announcement names it', async () => {
    const { pending, store, to } = setup();
    await pending()[0]!.answer(200, pendingFixture([], true));
    const groups = () => to('/groups');
    expect(groups()).toHaveLength(1);
    expect(groups()[0]!.path).toBe('/api/v1/groups?scope=mine');
    await groups()[0]!.answer(200, {
      items: [
        { id: 'g-design', name: 'Design', description: '', privacy: 'open', posting: 'members', isCompany: false, memberCount: 3, viewerRole: 'member', archivedAt: null, lastPostAt: null },
        { id: COMPANY_GROUP.id, name: 'Everyone', description: '', privacy: 'open', posting: 'members', isCompany: true, memberCount: 40, viewerRole: 'admin', archivedAt: null, lastPostAt: null },
      ],
      nextCursor: null,
    });
    expect(store.snapshot().companyGroupId).toBe(COMPANY_GROUP.id);
    refocus();
    await pending()[1]!.answer(200, pendingFixture([], true));
    expect(groups()).toHaveLength(1);
  });

  it('looks for the company group only once when the reader’s groups don’t include it', async () => {
    const { pending, store, to } = setup();
    await pending()[0]!.answer(200, pendingFixture([], true));
    await to('/groups')[0]!.answer(200, { items: [], nextCursor: null });
    expect(store.snapshot().companyGroupId).toBeNull();
    refocus();
    await pending()[1]!.answer(200, pendingFixture([], true));
    moveApp('background');
    moveApp('active');
    await pending()[2]!.answer(200, pendingFixture([], true));
    expect(to('/groups')).toHaveLength(1);
  });

  it('looks for the company group again after the next check when looking failed', async () => {
    const { pending, store, to } = setup();
    await pending()[0]!.answer(200, pendingFixture([], true));
    await to('/groups')[0]!.answer(503);
    refocus();
    await pending()[1]!.answer(200, pendingFixture([], true));
    expect(to('/groups')).toHaveLength(2);
    await to('/groups')[1]!.answer(200, {
      items: [{ id: COMPANY_GROUP.id, name: 'Everyone', description: '', privacy: 'open', posting: 'members', isCompany: true, memberCount: 40, viewerRole: 'admin', archivedAt: null, lastPostAt: null }],
      nextCursor: null,
    });
    expect(store.snapshot().companyGroupId).toBe(COMPANY_GROUP.id);
  });

  it('doesn’t look for the company group for readers who can’t publish', async () => {
    const { pending, to } = setup();
    await pending()[0]!.answer(200, pendingFixture([], false));
    expect(to('/groups')).toHaveLength(0);
  });

  it('forgets the announcements when Home goes, as it does on signing out', async () => {
    const { pending, store, hook } = setup();
    await pending()[0]!.answer(200, pendingFixture([first], true));
    hook.unmount();
    expect(store.snapshot().pending).toBeNull();
  });

  it('calls off looking for the company group when Home goes, so the next person doesn’t inherit it', async () => {
    const { pending, store, hook, to } = setup();
    await pending()[0]!.answer(200, pendingFixture([], true));
    const lookup = to('/groups')[0]!;
    hook.unmount();
    expect(lookup.signal.aborted).toBe(true);
    expect(store.snapshot().companyGroupId).toBeNull();
  });
});

describe('acknowledging', () => {
  async function loaded() {
    const context = setup();
    await context.pending()[0]!.answer(200, pendingFixture([first, second]));
    return context;
  }

  it('shows progress, and drops the banner only once the server has recorded it', async () => {
    const { hook, acknowledgements, ids, pending } = await loaded();
    let outcome: Promise<AcknowledgeOutcome> | undefined;
    act(() => {
      outcome = hook.result.current.acknowledge(first);
    });
    expect(hook.result.current.acknowledgingIds.has(first.id)).toBe(true);
    expect(ids()).toEqual([first.id, second.id]);
    // Pressed again meanwhile: nothing more is sent.
    await act(async () => {
      expect(await hook.result.current.acknowledge(first)).toEqual({ kind: 'busy' });
    });
    expect(acknowledgements(first.id)).toHaveLength(1);

    await acknowledgements(first.id)[0]!.answer(200, { ...first, viewer: { ...first.viewer, canAcknowledge: true, acknowledgedAt: '2027-01-01T10:00:00Z' } });
    expect(await outcome).toEqual({ kind: 'acknowledged' });
    expect(ids()).toEqual([second.id]);
    expect(hook.result.current.acknowledgingIds.size).toBe(0);
    // Checked again once it settles.
    expect(pending()).toHaveLength(2);
  });

  it('doesn’t let a check that began before the server recorded it bring it back', async () => {
    const { hook, acknowledgements, ids, pending } = await loaded();
    let outcome: Promise<AcknowledgeOutcome> | undefined;
    act(() => {
      outcome = hook.result.current.acknowledge(first);
    });
    refocus();
    const early = pending()[1]!;
    await acknowledgements(first.id)[0]!.answer(200, first);
    await outcome;
    // The check that was on its way was called off, and one made now is asked instead.
    expect(early.signal.aborted).toBe(true);
    await early.answer(200, pendingFixture([first, second]));
    expect(ids()).toEqual([second.id]);
    await pending()[2]!.answer(200, pendingFixture([second]));
    expect(ids()).toEqual([second.id]);
  });

  it('keeps both gone when two are acknowledged and the first one’s check is overtaken by the second’s', async () => {
    const { hook, acknowledgements, ids, pending } = await loaded();
    let firstOutcome: Promise<AcknowledgeOutcome> | undefined;
    let secondOutcome: Promise<AcknowledgeOutcome> | undefined;
    act(() => {
      firstOutcome = hook.result.current.acknowledge(first);
      secondOutcome = hook.result.current.acknowledge(second);
    });
    await acknowledgements(first.id)[0]!.answer(200, first);
    expect(await firstOutcome).toEqual({ kind: 'acknowledged' });
    const afterFirst = pending()[1]!;
    await acknowledgements(second.id)[0]!.answer(200, second);
    expect(await secondOutcome).toEqual({ kind: 'acknowledged' });
    expect(ids()).toEqual([]);
    // The first one's check, made before the second was recorded, is called off; its answer changes nothing.
    expect(afterFirst.signal.aborted).toBe(true);
    await afterFirst.answer(200, pendingFixture([second]));
    expect(ids()).toEqual([]);
    expect(pending()).toHaveLength(3);
    await pending()[2]!.answer(200, pendingFixture([]));
    expect(ids()).toEqual([]);
    expect(hook.result.current.acknowledgingIds.size).toBe(0);
  });

  it('keeps the banner when it fails, saying why, and checks again', async () => {
    const { hook, acknowledgements, ids, pending } = await loaded();
    let outcome: Promise<AcknowledgeOutcome> | undefined;
    act(() => {
      outcome = hook.result.current.acknowledge(second);
    });
    await acknowledgements(second.id)[0]!.answer(503);
    expect(await outcome).toMatchObject({ kind: 'failed', error: { kind: 'http', status: 503 } });
    expect(ids()).toEqual([first.id, second.id]);
    expect(hook.result.current.acknowledgingIds.size).toBe(0);
    expect(pending()).toHaveLength(2);
  });

  it('drops it at once when it has ended or gone meanwhile, without saying it was acknowledged', async () => {
    const { hook, acknowledgements, ids } = await loaded();
    let ended: Promise<AcknowledgeOutcome> | undefined;
    let gone: Promise<AcknowledgeOutcome> | undefined;
    act(() => {
      ended = hook.result.current.acknowledge(first);
      gone = hook.result.current.acknowledge(second);
    });
    await acknowledgements(first.id)[0]!.answer(409, { type: 'about:blank', title: 'Ended', status: 409, code: 'announcement_ended' });
    await acknowledgements(second.id)[0]!.answer(404, { type: 'about:blank', title: 'Not found', status: 404, code: 'not_found' });
    expect(await ended).toEqual({ kind: 'gone' });
    expect(await gone).toEqual({ kind: 'gone' });
    expect(ids()).toEqual([]);
  });
});

describe('the Announcements row in Me', () => {
  it('appears once the server says the reader may publish, and goes when they sign out', () => {
    const store = createAnnouncementsStore();
    const me = renderHook(() => mayListAnnouncements(useAnnouncementsSnapshot(store)));
    expect(me.result.current).toBe(false);
    act(() => store.fetched(store.beginFetch(), pendingFixture([first], false)));
    expect(me.result.current).toBe(false);
    act(() => store.fetched(store.beginFetch(), pendingFixture([], true)));
    expect(me.result.current).toBe(true);
    act(() => store.clear());
    expect(me.result.current).toBe(false);
  });
});
