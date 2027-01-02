import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch } from './api';
import { patchPost, type AppEvent } from './events';
import {
  POST_SETTINGS_COPY,
  changePostSetting,
  createOwnSettings,
  listSavedPosts,
  postSettingsMarker,
  setPostSetting,
  settingsPatch,
} from './postSettings';
import { noReactionsFixture, postPlaceholders, postViewer } from '../test/fixtures';
import type { Post } from '@beacon/core';

const BASE = 'https://beacon.example.com';

function answering(status: number, body?: unknown) {
  const fetch = vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
  return { fetch, api: createApiClient({ baseUrl: BASE, token: 'tok', fetch }) };
}

function sent(fetch: ReturnType<typeof answering>['fetch']) {
  const [url, init] = fetch.mock.calls[0]!;
  return { method: init.method, url: url.replace(`${BASE}/api/v1`, '') };
}

const post = (id: string): Post => ({
  id,
  group: { id: 'g-1', name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
  body: 'Hello',
  createdAt: '2026-12-31T09:00:00Z',
  editedAt: null,
  pinned: false,
  ...postPlaceholders(),
  reactions: { ...noReactionsFixture(), recent: [] },
  viewer: postViewer({ saved: true }),
});

describe('setPostSetting', () => {
  it.each([
    ['saved', true, 'PUT', '/posts/p-1/save'],
    ['saved', false, 'DELETE', '/posts/p-1/save'],
    ['following', true, 'PUT', '/posts/p-1/follow'],
    ['following', false, 'DELETE', '/posts/p-1/follow'],
    ['muted', true, 'PUT', '/posts/p-1/mute'],
    ['muted', false, 'DELETE', '/posts/p-1/mute'],
  ] as const)('%s %s is %s %s', async (setting, on, method, url) => {
    const { fetch, api } = answering(200, { saved: true, following: false, muted: false });
    const result = await setPostSetting(api, 'p-1', setting, on);
    expect(sent(fetch)).toEqual({ method, url });
    expect(result).toEqual({ ok: true, data: { saved: true, following: false, muted: false } });
  });

  it('counts only settings that are exactly true', async () => {
    const { api } = answering(200, { saved: 'yes', following: true });
    expect(await setPostSetting(api, 'p-1', 'following', true)).toEqual({
      ok: true,
      data: { saved: false, following: true, muted: false },
    });
  });

  it('reports the server’s refusal', async () => {
    const { api } = answering(409, { code: 'saved_limit', title: 'Conflict' });
    expect(await setPostSetting(api, 'p-1', 'saved', true)).toMatchObject({ ok: false, error: { kind: 'http', status: 409, code: 'saved_limit' } });
  });
});

describe('listSavedPosts', () => {
  it('asks for a page of saved posts', async () => {
    const { fetch, api } = answering(200, { items: [post('p-2')], nextCursor: 'c2' });
    const result = await listSavedPosts(api, { cursor: 'c1' });
    expect(sent(fetch)).toEqual({ method: 'GET', url: '/me/saved-posts?cursor=c1&limit=20' });
    expect(result.ok && result.data.items.map((item) => item.id)).toEqual(['p-2']);
    expect(result.ok && result.data.nextCursor).toBe('c2');
  });
});

describe('settingsPatch', () => {
  it('names only the settings, for each screen to set in its own copy', () => {
    expect(settingsPatch({ saved: false, following: true, muted: false })).toEqual({ settings: { saved: false, following: true, muted: false } });
  });
});

describe('the marker in a post’s header', () => {
  it('says “Muted” on a muted post, and tells screen readers what that means and where to undo it', () => {
    expect(postSettingsMarker(postViewer({ muted: true, saved: true }))).toEqual({
      icon: 'muted',
      text: 'Muted',
      spoken: 'Muted: you won’t be notified about this post. Unmute it from More actions.',
    });
    expect(postSettingsMarker(postViewer({ saved: true, following: true }))).toBeNull();
  });
});

describe('the reader’s own settings over a copy fetched meanwhile', () => {
  const fetched = (id: string) => ({ ...post(id), viewer: postViewer({ canEdit: true }) });

  it('keeps what’s shown here while a change to it is on its way', () => {
    const own = createOwnSettings();
    const settled = own.begin('p-1');
    own.shown('p-1', { saved: true, following: true, muted: false });
    const mark = own.mark('p-1');
    expect(own.over(fetched('p-1'), mark).viewer).toEqual(postViewer({ canEdit: true, saved: true, following: true }));
    settled();
    // Fetched while it was on its way: still older.
    expect(own.over(fetched('p-1'), mark).viewer).toEqual(postViewer({ canEdit: true, saved: true, following: true }));
  });

  it('keeps what’s shown here when a change was made while the copy was on its way', () => {
    const own = createOwnSettings();
    const mark = own.mark('p-2');
    own.begin('p-2')();
    own.shown('p-2', { saved: true });
    expect(own.over(fetched('p-2'), mark).viewer).toEqual(postViewer({ canEdit: true, saved: true }));
  });

  it('takes the copy’s own once nothing changed here since it was asked for', () => {
    const own = createOwnSettings();
    own.begin('p-3')();
    own.shown('p-3', { saved: true });
    const copy = fetched('p-3');
    expect(own.over(copy, own.mark('p-3'))).toBe(copy);
    const other = fetched('p-4');
    expect(own.over(other, own.mark('p-4'))).toBe(other);
  });
});

describe('the action sheet’s words', () => {
  it('names each action by what it does, with a hint, what’s said once it’s done and, as on the web, what didn’t happen', () => {
    expect(POST_SETTINGS_COPY.save).toMatchObject({ label: 'Save post', done: 'Post saved.', failed: 'The post wasn’t saved' });
    expect(POST_SETTINGS_COPY.unsave).toMatchObject({ label: 'Remove from saved', done: 'Removed from saved.' });
    expect(POST_SETTINGS_COPY.mute.hint).toBe('No notifications about this post, even mentions');
    expect(POST_SETTINGS_COPY.unfollow.done).toBe('Unfollowed. You’ll still be notified about replies and mentions.');
    for (const copy of Object.values(POST_SETTINGS_COPY)) {
      expect(copy.hint).toMatch(/\S/);
      expect(copy.failed).toMatch(/^The post wasn’t [a-z ]+$/);
    }
  });
});

describe('changePostSetting', () => {
  function deps(answers: ApiResultLike[]) {
    const events: AppEvent[] = [];
    const announced: string[] = [];
    const failures: string[] = [];
    let call = 0;
    const fetch = vi.fn<ApiFetch>(async () => {
      const answer = answers[Math.min(call++, answers.length - 1)]!;
      return { status: answer.status, headers: { get: () => null }, text: async () => JSON.stringify(answer.body) };
    });
    const api = createApiClient({ baseUrl: BASE, token: 'tok', fetch });
    const notifications = { invalidate: vi.fn() };
    const own = createOwnSettings();
    return {
      fetch,
      events,
      announced,
      failures,
      notifications,
      own,
      value: {
        api,
        emit: (event: AppEvent) => events.push(event),
        announce: (m: string) => announced.push(m),
        fail: (title: string) => failures.push(title),
        notifications,
        own,
      },
    };
  }
  type ApiResultLike = { status: number; body: unknown };
  const viewerOf = (event: AppEvent | undefined) => (event?.type === 'post-patched' ? event.patch.settings : undefined);

  it('shows the change at once, then the server’s answer, and announces it', async () => {
    const d = deps([{ status: 200, body: { saved: false, following: false, muted: true } }]);
    const shown = { ...post('p-10'), viewer: postViewer({ following: true }) };
    const sending = changePostSetting(d.value, shown, 'mute');
    expect(viewerOf(d.events[0])).toMatchObject({ following: false, muted: true });
    await sending;
    expect(viewerOf(d.events[1])).toMatchObject({ saved: false, following: false, muted: true });
    expect(d.announced).toEqual(['Post muted. You won’t be notified about it.']);
    expect(d.failures).toEqual([]);
  });

  it('puts the settings back and explains when the change fails', async () => {
    const d = deps([{ status: 409, body: { code: 'saved_limit', title: 'Conflict' } }]);
    const shown = { ...post('p-11'), viewer: postViewer() };
    await changePostSetting(d.value, shown, 'save');
    expect(viewerOf(d.events[0])?.saved).toBe(true);
    expect(viewerOf(d.events[1])?.saved).toBe(false);
    expect(d.failures).toEqual(['The post wasn’t saved']);
    expect(d.announced).toEqual([]);
  });

  it('sends quick changes in order, and keeps only the last answer', async () => {
    const d = deps([
      { status: 200, body: { saved: true, following: false, muted: false } },
      { status: 200, body: { saved: false, following: false, muted: false } },
    ]);
    const shown = { ...post('p-12'), viewer: postViewer() };
    const first = changePostSetting(d.value, shown, 'save');
    const second = changePostSetting(d.value, { ...shown, viewer: postViewer({ saved: true }) }, 'unsave');
    await Promise.all([first, second]);
    expect(d.fetch.mock.calls.map(([, init]) => init.method)).toEqual(['PUT', 'DELETE']);
    expect(d.announced).toEqual(['Removed from saved.']);
    expect(viewerOf(d.events.at(-1))?.saved).toBe(false);
  });

  it('sets only the three settings in each screen’s own copy', async () => {
    const d = deps([{ status: 200, body: { saved: true, following: true, muted: false } }]);
    // The sheet was opened on a copy that could still be edited; this screen's copy is newer.
    const shown = { ...post('p-13'), viewer: postViewer({ canEdit: true, following: true }) };
    const newer = { ...post('p-13'), body: 'Edited', viewer: postViewer({ canComment: true, following: true }) };
    await changePostSetting(d.value, shown, 'save');
    const patched = d.events.map((event) => (event.type === 'post-patched' ? patchPost(newer, event.patch) : newer));
    for (const copy of patched) {
      expect(copy.body).toBe('Edited');
      expect(copy.viewer).toEqual(postViewer({ canComment: true, saved: true, following: true }));
    }
  });

  it('refreshes the notifications and their badges once muting or unmuting is made', async () => {
    const d = deps([
      { status: 200, body: { saved: true, following: false, muted: false } },
      { status: 200, body: { saved: true, following: false, muted: true } },
      { status: 200, body: { saved: true, following: true, muted: false } },
      { status: 500, body: { code: 'internal', title: 'Oops' } },
    ]);
    const shown = { ...post('p-14'), viewer: postViewer() };
    await changePostSetting(d.value, shown, 'save');
    expect(d.notifications.invalidate).not.toHaveBeenCalled();

    const muting = changePostSetting(d.value, { ...shown, viewer: postViewer({ saved: true }) }, 'mute');
    expect(d.notifications.invalidate).not.toHaveBeenCalled();
    await muting;
    expect(d.notifications.invalidate).toHaveBeenCalledTimes(1);

    await changePostSetting(d.value, { ...shown, viewer: postViewer({ saved: true, muted: true }) }, 'unmute');
    expect(d.notifications.invalidate).toHaveBeenCalledTimes(2);
    // Nothing changed on the server.
    await changePostSetting(d.value, { ...shown, viewer: postViewer({ saved: true, following: true }) }, 'mute');
    expect(d.notifications.invalidate).toHaveBeenCalledTimes(2);
  });

  it('still explains a failure when a change to another setting follows it', async () => {
    const d = deps([
      { status: 409, body: { code: 'saved_limit', title: 'Conflict' } },
      { status: 200, body: { saved: false, following: true, muted: false } },
    ]);
    const shown = { ...post('p-15'), viewer: postViewer() };
    const saving = changePostSetting(d.value, shown, 'save');
    const following = changePostSetting(d.value, { ...shown, viewer: postViewer({ saved: true }) }, 'follow');
    await saving;
    expect(d.failures).toEqual(['The post wasn’t saved']);
    // Only its own setting goes back: the follow on its way still shows.
    expect(viewerOf(d.events.at(-1))).toEqual({ saved: false });
    await following;
    expect(d.announced).toEqual(['Following this post. You’ll be notified about new comments.']);
    expect(viewerOf(d.events.at(-1))).toEqual({ saved: false, following: true, muted: false });
  });

  it('says nothing of a failure the person already undid', async () => {
    const d = deps([
      { status: 409, body: { code: 'saved_limit', title: 'Conflict' } },
      { status: 200, body: { saved: false, following: false, muted: false } },
    ]);
    const shown = { ...post('p-16'), viewer: postViewer() };
    const saving = changePostSetting(d.value, shown, 'save');
    const unsaving = changePostSetting(d.value, { ...shown, viewer: postViewer({ saved: true }) }, 'unsave');
    await Promise.all([saving, unsaving]);
    expect(d.failures).toEqual([]);
    expect(d.announced).toEqual(['Removed from saved.']);
  });

  it('keeps what it shows over a copy of the post fetched while it’s on its way', async () => {
    const d = deps([{ status: 200, body: { saved: true, following: false, muted: false } }]);
    const shown = { ...post('p-17'), viewer: postViewer() };
    const saving = changePostSetting(d.value, shown, 'save');
    const mark = d.own.mark('p-17');
    expect(d.own.over({ ...shown, body: 'Edited' }, mark).viewer.saved).toBe(true);
    await saving;
    expect(d.own.over({ ...shown, body: 'Edited' }, mark).viewer.saved).toBe(true);
    const later = { ...shown, viewer: postViewer({ saved: true, following: true }) };
    expect(d.own.over(later, d.own.mark('p-17'))).toBe(later);
  });
});
