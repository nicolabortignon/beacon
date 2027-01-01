// @vitest-environment jsdom
// The composer's link preview against a fake server and fake timers: it asks only once typing has
// paused, follows the first link, honours removal until the first link changes, and stays out of
// the way of attachments and polls.

import { MEDIA_LIMITS, type LinkPreview } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch, type ApiRequestInit } from '../api';
import { firstLink, linkPreviewField } from './state';
import { useComposerLinkPreview, type ComposerLinkPreviewOptions } from './useComposerLinkPreview';

const DEBOUNCE = MEDIA_LIMITS.linkPreviewDebounceMs;

const previewFor = (url: string, title = `Title of ${url}`): LinkPreview => ({ url, title, description: null, siteName: 'Example', image: null });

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
    initialProps: { api, source: '', suppressed: false, editing: false, ...initial },
  });
  const type = (source: string, rest: Partial<ComposerLinkPreviewOptions> = {}) => hook.rerender({ api, source, suppressed: false, editing: false, ...rest });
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
    const onPost = { body: 'https://example.org/a', linkPreview: previewFor('https://example.org/a') };

    it('shows the post’s own preview without asking, and turns it off when removed', async () => {
      const { hook, requests } = setup({ editing: true, source: onPost.body });
      act(() => hook.result.current.loadPost(onPost));
      await wait(DEBOUNCE);
      expect(requests).toHaveLength(0);
      expect(hook.result.current.card).toEqual({ kind: 'preview', preview: onPost.linkPreview });
      expect(hook.result.current.field).toBeUndefined();

      act(() => hook.result.current.remove());
      expect(hook.result.current.field).toBe(false);
    });

    it('leaves a preview that’s off (or not there) alone, and turns it on for a new first link', async () => {
      const { hook, requests, type } = setup({ editing: true, source: onPost.body });
      act(() => hook.result.current.loadPost({ body: onPost.body, linkPreview: null }));
      await wait(DEBOUNCE);
      expect(requests).toHaveLength(0);
      expect(hook.result.current.card).toEqual({ kind: 'none' });
      expect(hook.result.current.field).toBeUndefined();

      type('https://example.org/b', { editing: true });
      await wait(DEBOUNCE);
      requests[0]!.respond(previewFor('https://example.org/b'));
      await wait(0);
      expect(hook.result.current.card).toMatchObject({ kind: 'preview' });
      expect(hook.result.current.field).toBe(true);
    });
  });
});

describe('linkPreviewField', () => {
  it('sends false only for a removal the person made, and true only to turn a preview back on', () => {
    const base = { link: 'https://a.example/', removedFor: null, previews: {}, loading: null, initial: null };
    expect(linkPreviewField(base)).toBeUndefined();
    expect(linkPreviewField({ ...base, removedFor: 'https://a.example/' })).toBe(false);
    expect(linkPreviewField({ ...base, removedFor: 'https://a.example/', initial: { link: 'https://a.example/', on: false } })).toBeUndefined();
    expect(linkPreviewField({ ...base, initial: { link: 'https://a.example/', on: true }, removedFor: 'https://a.example/' })).toBe(false);
    expect(linkPreviewField({ ...base, link: 'https://b.example/', initial: { link: 'https://a.example/', on: false } })).toBe(true);
    expect(linkPreviewField({ ...base, link: null, initial: { link: 'https://a.example/', on: false } })).toBeUndefined();
  });
});
