import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch } from './api';
import type { AppEvent } from './events';
import { POST_SETTINGS_COPY, changePostSetting, listSavedPosts, setPostSetting, settingsPatch } from './postSettings';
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
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null },
  body: 'Hello',
  createdAt: '2026-12-31T09:00:00Z',
  editedAt: null,
  pinned: false,
  ...postPlaceholders(),
  reactions: noReactionsFixture(),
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
  it('changes only the post’s own settings in its viewer flags', () => {
    const shown = { ...post('p-1'), viewer: postViewer({ canEdit: true, saved: true }) };
    expect(settingsPatch(shown, { saved: false, following: true, muted: false })).toEqual({
      viewer: postViewer({ canEdit: true, following: true }),
    });
  });
});

describe('the action sheet’s words', () => {
  it('names each action by what it does, with a hint and what’s said once it’s done', () => {
    expect(POST_SETTINGS_COPY.save).toMatchObject({ label: 'Save post', done: 'Post saved.' });
    expect(POST_SETTINGS_COPY.unsave).toMatchObject({ label: 'Remove from saved', done: 'Removed from saved.' });
    expect(POST_SETTINGS_COPY.mute.hint).toBe('No notifications about this post, even mentions');
    expect(POST_SETTINGS_COPY.unfollow.done).toBe('Unfollowed. You’ll still be notified about replies and mentions.');
    for (const copy of Object.values(POST_SETTINGS_COPY)) {
      expect(copy.hint).toMatch(/\S/);
      expect(copy.failed).toMatch(/^Couldn’t /);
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
    return {
      fetch,
      events,
      announced,
      failures,
      value: { api, emit: (event: AppEvent) => events.push(event), announce: (m: string) => announced.push(m), fail: (title: string) => failures.push(title) },
    };
  }
  type ApiResultLike = { status: number; body: unknown };
  const viewerOf = (event: AppEvent | undefined) => (event?.type === 'post-patched' ? event.patch.viewer : undefined);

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
    expect(d.failures).toEqual(['Couldn’t save the post']);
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
});
