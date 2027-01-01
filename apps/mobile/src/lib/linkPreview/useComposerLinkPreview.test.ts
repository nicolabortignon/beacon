// @vitest-environment jsdom
// The composer's link preview against a fake server and fake timers: it asks only once typing has
// paused, follows the first link, honours removal until the first link changes, and stays out of
// the way of attachments and polls.

import { MEDIA_LIMITS, type Attachment, type LinkPreview, type Poll } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch, type ApiRequestInit } from '../api';
import { firstLink, linkPreviewField, previewSettingOf, type LinkPreviewState } from './state';
import { useComposerLinkPreview, type ComposerLinkPreviewOptions } from './useComposerLinkPreview';

const DEBOUNCE = MEDIA_LIMITS.linkPreviewDebounceMs;

const previewFor = (url: string, title = `Title of ${url}`): LinkPreview => ({ url, title, description: null, siteName: 'Example', image: null });

const photo: Attachment = {
  id: 'm-1',
  kind: 'image',
  name: 'team.jpg',
  contentType: 'image/jpeg',
  size: 1000,
  width: 800,
  height: 600,
  animated: false,
  placeholder: null,
  altText: '',
  urls: { full: '/api/v1/media/m-1/full', large: '/api/v1/media/m-1/large', thumb: null },
};

const poll: Poll = {
  options: [
    { id: 'o-1', text: 'Tuesday', voteCount: 0 },
    { id: 'o-2', text: 'Thursday', voteCount: 0 },
  ],
  multipleChoice: false,
  closesAt: null,
  closedAt: null,
  voterCount: 0,
  viewerVotes: [],
  viewer: { canVote: true, canClose: false },
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A server that answers each preview request when the test says so. */
function setup(initial: Partial<ComposerLinkPreviewOptions> = {}) {
  const requests: { url: string; init: ApiRequestInit; respond: (preview: LinkPreview | null) => void; fail: () => void }[] = [];
  const fetch = vi.fn<ApiFetch>(
    (_url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        requests.push({
          url: (JSON.parse(init.body!) as { url: string }).url,
          init,
          respond: (preview) => resolve({ status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ preview }) }),
          fail: () => resolve({ status: 503, headers: { get: () => null }, text: async () => '' }),
        });
      }),
  );
  const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 't', fetch, timeoutMs: 60_000 });
  const hook = renderHook((props: ComposerLinkPreviewOptions) => useComposerLinkPreview(props), {
    initialProps: { api, source: '', suppressed: false, ...initial },
  });
  const type = (source: string, rest: Partial<ComposerLinkPreviewOptions> = {}) => hook.rerender({ api, source, suppressed: false, ...rest });
  return { hook, requests, type, api };
}

/** Moves the clock and lets answers land. */
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('firstLink', () => {
  it('is the first http(s) link outside code, as the server picks it', () => {
    expect(firstLink('See `https://code.example` and https://example.org/a then https://example.org/b')).toBe('https://example.org/a');
    expect(firstLink('Mail me at mailto:ada@example.org')).toBeNull();
    expect(firstLink('')).toBeNull();
  });
});

describe('useComposerLinkPreview', () => {
  it('asks for the first link’s preview only once typing has paused', async () => {
    const { hook, requests, type } = setup();
    type('Look at https://example.org/a');
    await wait(DEBOUNCE - 1);
    type('Look at https://example.org/a!');
    await wait(DEBOUNCE - 1);
    expect(requests).toHaveLength(0);

    await wait(1);
    expect(requests.map((request) => request.url)).toEqual(['https://example.org/a']);
    expect(hook.result.current.card).toEqual({ kind: 'loading', link: 'https://example.org/a' });

    requests[0]!.respond(previewFor('https://example.org/a'));
    await wait(0);
    expect(hook.result.current.card).toEqual({ kind: 'preview', preview: previewFor('https://example.org/a') });
    expect(hook.result.current.field).toBeUndefined();
  });

  it('removes the card and turns the preview off until a different first link comes along', async () => {
    const { hook, requests, type } = setup();
    type('https://example.org/a');
    await wait(DEBOUNCE);
    requests[0]!.respond(previewFor('https://example.org/a'));
    await wait(0);

    act(() => hook.result.current.remove());
    expect(hook.result.current.card).toEqual({ kind: 'none' });
    expect(hook.result.current.field).toBe(false);

    type('https://example.org/a and more text');
    await wait(DEBOUNCE);
    expect(hook.result.current.card).toEqual({ kind: 'none' });

    type('https://example.org/b');
    await wait(DEBOUNCE);
    requests[1]!.respond(previewFor('https://example.org/b'));
    await wait(0);
    expect(hook.result.current.card).toMatchObject({ kind: 'preview', preview: { url: 'https://example.org/b' } });
    expect(hook.result.current.field).toBeUndefined();

    // The first link's preview was remembered, and removing it no longer applies.
    type('https://example.org/a');
    await wait(DEBOUNCE);
    expect(requests).toHaveLength(2);
    expect(hook.result.current.card).toMatchObject({ kind: 'preview', preview: { url: 'https://example.org/a' } });
  });

  it('shows nothing and asks nothing while the post has attachments or a poll', async () => {
    const { hook, requests, type } = setup();
    type('https://example.org/a', { suppressed: true });
    await wait(DEBOUNCE);
    expect(requests).toHaveLength(0);
    expect(hook.result.current.card).toEqual({ kind: 'none' });

    type('https://example.org/a', { suppressed: false });
    await wait(0);
    expect(requests).toHaveLength(1);
  });

  it('shows nothing when the server has no preview, or can’t be reached', async () => {
    const { hook, requests, type } = setup();
    type('https://example.org/none');
    await wait(DEBOUNCE);
    requests[0]!.respond(null);
    await wait(0);
    expect(hook.result.current.card).toEqual({ kind: 'none' });

    type('https://example.org/down');
    await wait(DEBOUNCE);
    requests[1]!.fail();
    await wait(0);
    expect(hook.result.current.card).toEqual({ kind: 'none' });
  });

  it('drops the answer for a link that’s no longer first', async () => {
    const { hook, requests, type } = setup();
    type('https://example.org/a');
    await wait(DEBOUNCE);
    type('https://example.org/b');
    await wait(DEBOUNCE);
    expect(requests[0]!.init.signal.aborted).toBe(true);
    requests[1]!.respond(previewFor('https://example.org/b'));
    await wait(0);
    expect(hook.result.current.card).toMatchObject({ kind: 'preview', preview: { url: 'https://example.org/b' } });
  });

  it('forgets the card once the text has no link', async () => {
    const { hook, requests, type } = setup();
    type('https://example.org/a');
    await wait(DEBOUNCE);
    requests[0]!.respond(previewFor('https://example.org/a'));
    await wait(0);
    type('no link now');
    await wait(DEBOUNCE);
    expect(hook.result.current.card).toEqual({ kind: 'none' });
    expect(hook.result.current.field).toBeUndefined();
  });

  describe('editing', () => {
    const onPost = { body: 'https://example.org/a', linkPreview: previewFor('https://example.org/a'), attachments: [], poll: null };

    it('shows the post’s own preview without asking, and turns it off when removed', async () => {
      const { hook, requests } = setup({ source: onPost.body });
      act(() => hook.result.current.loadPost(onPost));
      await wait(DEBOUNCE);
      expect(requests).toHaveLength(0);
      expect(hook.result.current.card).toEqual({ kind: 'preview', preview: onPost.linkPreview });
      expect(hook.result.current.field).toBeUndefined();

      act(() => hook.result.current.remove());
      expect(hook.result.current.field).toBe(false);
    });

    it('leaves a preview that’s off (or not there) alone, and turns it on for a new first link', async () => {
      const { hook, requests, type } = setup({ source: onPost.body });
      act(() => hook.result.current.loadPost({ ...onPost, linkPreview: null }));
      await wait(DEBOUNCE);
      expect(requests).toHaveLength(0);
      expect(hook.result.current.card).toEqual({ kind: 'none' });
      expect(hook.result.current.field).toBeUndefined();

      type('https://example.org/b');
      await wait(DEBOUNCE);
      requests[0]!.respond(previewFor('https://example.org/b'));
      await wait(0);
      expect(hook.result.current.card).toMatchObject({ kind: 'preview' });
      expect(hook.result.current.field).toBe(true);
    });

    it('turns a preview that was off on for a new first link, even when the server has nothing for it yet', async () => {
      const { hook, requests, type } = setup({ source: onPost.body });
      act(() => hook.result.current.loadPost({ ...onPost, linkPreview: null }));
      type('https://example.org/b');
      await wait(DEBOUNCE);
      requests[0]!.respond(null);
      await wait(0);
      expect(hook.result.current.card).toEqual({ kind: 'none' });
      expect(hook.result.current.field).toBe(true);

      type('https://example.org/c');
      await wait(DEBOUNCE);
      requests[1]!.fail();
      await wait(0);
      expect(hook.result.current.field).toBe(true);
    });

    it('turns a preview that was off back on when the first link returns to the post’s own with its card', async () => {
      const { hook, requests, type } = setup({ source: onPost.body });
      act(() => hook.result.current.loadPost({ ...onPost, linkPreview: null }));
      type('https://example.org/b');
      await wait(DEBOUNCE);
      requests[0]!.respond(previewFor('https://example.org/b'));
      await wait(0);

      type('https://example.org/a');
      await wait(DEBOUNCE);
      requests[1]!.respond(previewFor('https://example.org/a'));
      await wait(0);
      expect(hook.result.current.card).toMatchObject({ kind: 'preview', preview: { url: 'https://example.org/a' } });
      expect(hook.result.current.field).toBe(true);
    });

    it('once a post’s attachments are removed, shows the preview it will get, and sends that choice', async () => {
      const withPhoto = { ...onPost, linkPreview: null, attachments: [photo] };
      const { hook, requests, type } = setup({ source: withPhoto.body, suppressed: true });
      act(() => hook.result.current.loadPost(withPhoto));
      await wait(DEBOUNCE);
      expect(hook.result.current.card).toEqual({ kind: 'none' });
      expect(hook.result.current.field).toBeUndefined();

      type(withPhoto.body, { suppressed: false });
      await wait(0);
      requests[0]!.respond(previewFor('https://example.org/a'));
      await wait(0);
      expect(hook.result.current.card).toMatchObject({ kind: 'preview' });
      expect(hook.result.current.field).toBe(true);

      act(() => hook.result.current.remove());
      expect(hook.result.current.field).toBe(false);
    });
  });
});

describe('previewSettingOf', () => {
  it('reads the setting from the post: a preview means on, none means off, unless attachments or a poll keep it away', () => {
    expect(previewSettingOf({ linkPreview: previewFor('https://a.example/'), attachments: [], poll: null })).toBe('on');
    expect(previewSettingOf({ linkPreview: null, attachments: [], poll: null })).toBe('off');
    expect(previewSettingOf({ linkPreview: null, attachments: [photo], poll: null })).toBe('unknown');
    expect(previewSettingOf({ linkPreview: null, attachments: [], poll })).toBe('unknown');
  });
});

describe('linkPreviewField', () => {
  const A = 'https://a.example/';
  const B = 'https://b.example/';
  const base: LinkPreviewState = { link: A, removedFor: null, previews: { [A]: previewFor(A) }, loading: null, initial: null };

  it('for a new post, or one whose preview was on, says only that the person removed it', () => {
    expect(linkPreviewField(base, false)).toBeUndefined();
    expect(linkPreviewField({ ...base, removedFor: A }, false)).toBe(false);
    expect(linkPreviewField({ ...base, initial: { link: A, setting: 'on' } }, false)).toBeUndefined();
    expect(linkPreviewField({ ...base, initial: { link: A, setting: 'on' }, removedFor: A }, false)).toBe(false);
  });

  it('for a post whose preview was off, turns it on for a new first link, or whenever a card is showing', () => {
    const off = { ...base, initial: { link: A, setting: 'off' as const } };
    expect(linkPreviewField({ ...off, removedFor: A }, false)).toBeUndefined();
    expect(linkPreviewField(off, false)).toBe(true);
    expect(linkPreviewField(off, true)).toBeUndefined();
    expect(linkPreviewField({ ...off, link: null }, false)).toBeUndefined();
    // A new first link, whether or not the server has a preview for it yet, or a card can show.
    expect(linkPreviewField({ ...off, link: B, previews: { [B]: previewFor(B) } }, false)).toBe(true);
    expect(linkPreviewField({ ...off, link: B, previews: { [B]: null } }, false)).toBe(true);
    expect(linkPreviewField({ ...off, link: B, previews: {} }, false)).toBe(true);
    expect(linkPreviewField({ ...off, link: B, previews: {} }, true)).toBe(true);
    expect(linkPreviewField({ ...off, link: B, removedFor: B }, false)).toBeUndefined();
  });

  it('for a post that can’t say, sends what the person sees: on with a card or a new link, off once removed', () => {
    const unknown = { ...base, initial: { link: A, setting: 'unknown' as const } };
    expect(linkPreviewField(unknown, false)).toBe(true);
    expect(linkPreviewField({ ...unknown, removedFor: A }, false)).toBe(false);
    expect(linkPreviewField(unknown, true)).toBeUndefined();
    expect(linkPreviewField({ ...unknown, link: B, previews: {} }, true)).toBe(true);
  });
});
