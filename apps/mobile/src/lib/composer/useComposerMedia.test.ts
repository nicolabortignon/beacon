// @vitest-environment jsdom
// The composer's media as one piece: what it adds to the post and the status checks, edit mode, and
// the rules that keep polls, attachments and link previews apart.

import type { Attachment, LinkPreview } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch } from '../api';
import type { AttachmentDeps } from '../attachments/useComposerAttachments';
import type { UploadTransport } from '../mediaApi';
import { useComposerMedia, type ComposerMediaOptions } from './useComposerMedia';

afterEach(cleanup);

const image = (id: string, altText = ''): Attachment => ({
  id,
  kind: 'image',
  name: `${id}.jpg`,
  contentType: 'image/jpeg',
  size: 1000,
  width: 800,
  height: 600,
  animated: false,
  placeholder: null,
  altText,
  urls: { full: `/api/v1/media/${id}/full`, large: `/api/v1/media/${id}/large`, thumb: `/api/v1/media/${id}/thumb` },
});

const preview: LinkPreview = { url: 'https://example.org/', title: 'Example', description: null, siteName: null, image: null };

function setup(options: Partial<ComposerMediaOptions> = {}) {
  const answers: ((attachment: Attachment) => void)[] = [];
  const transport = vi.fn<UploadTransport>(
    () =>
      new Promise((resolve) => {
        answers.push((attachment) => resolve({ status: 201, headers: {}, body: JSON.stringify(attachment) }));
      }),
  );
  const deps: AttachmentDeps = { prepare: async ({ file }) => file, transport, discard: () => undefined };
  const fetch = vi.fn<ApiFetch>(async () => ({ status: 204, headers: { get: () => null }, text: async () => '' }));
  const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 't', fetch });
  const hook = renderHook((props: ComposerMediaOptions) => useComposerMedia(props), {
    initialProps: { api, source: '', editing: false, pollActive: false, deps, ...options },
  });
  return { hook, answers, api, deps };
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const photo = { file: { uri: 'file:///picker/a.jpg', name: 'a.jpg', mimeType: 'image/jpeg', kind: 'image' as const, size: 1, width: 1, height: 1 }, convert: false };

describe('useComposerMedia', () => {
  it('counts attachments on their way, so a post of photos alone can be sent and waits for them', async () => {
    const { hook, answers } = setup();
    expect(hook.result.current.status).toEqual({ attachmentCount: 0, hasMedia: false, otherChanges: false });

    act(() => {
      hook.result.current.attachments.add([photo]);
    });
    await settle();
    expect(hook.result.current.status).toEqual({ attachmentCount: 1, hasMedia: true, otherChanges: false });
    expect(hook.result.current.waitingFor).toBe(1);

    answers[0]!(image('m-1'));
    await settle();
    expect(hook.result.current.waitingFor).toBe(0);
    expect(hook.result.current.draft).toEqual({ attachments: [{ id: 'm-1', altText: '' }], linkPreview: undefined });
  });

  it('holds the post back while an upload has failed', async () => {
    const { hook } = setup({ deps: { prepare: async () => Promise.reject(new Error('unreadable')), transport: vi.fn(), discard: () => undefined } });
    act(() => {
      hook.result.current.attachments.add([photo]);
    });
    await settle();
    expect(hook.result.current.blocked).toBe(true);
    expect(hook.result.current.status.attachmentCount).toBe(0);
  });

  it('hides the link preview while there are attachments', async () => {
    const { hook } = setup({ source: 'https://example.org/' });
    expect(hook.result.current.linkPreviewSuppressed).toBe(false);
    act(() => {
      hook.result.current.attachments.add([photo]);
    });
    expect(hook.result.current.linkPreviewSuppressed).toBe(true);
  });

  it('offers a poll only while the post has no attachments, and never when editing', async () => {
    const { hook } = setup();
    expect(hook.result.current.canAddPoll).toBe(true);
    act(() => {
      hook.result.current.attachments.add([photo]);
    });
    expect(hook.result.current.canAddPoll).toBe(false);
    await settle();

    expect(setup({ editing: true }).hook.result.current.canAddPoll).toBe(false);
  });

  it('takes no attachments and shows no link preview while there’s a poll', () => {
    const { hook } = setup({ pollActive: true, source: 'https://example.org/' });
    expect(hook.result.current.canAttach).toBe(false);
    expect(hook.result.current.linkPreviewSuppressed).toBe(true);
  });

  describe('editing', () => {
    it('starts from the post’s attachments and preview, with nothing changed', () => {
      const { hook } = setup({ editing: true, source: 'https://example.org/' });
      act(() => hook.result.current.loadPost({ body: 'https://example.org/', attachments: [image('m-1', 'Whiteboard'), image('m-2')], linkPreview: null, linkPreviewOff: false, poll: null }));
      expect(hook.result.current.attachments.items.map((item) => item.status === 'done' && item.attachment.id)).toEqual(['m-1', 'm-2']);
      expect(hook.result.current.attachmentsChanged).toBe(false);
      expect(hook.result.current.status).toEqual({ attachmentCount: 2, hasMedia: true, otherChanges: false });
      expect(hook.result.current.draft.attachments).toEqual([
        { id: 'm-1', altText: 'Whiteboard' },
        { id: 'm-2', altText: '' },
      ]);
    });

    it('notices removed attachments and changed descriptions, and sends the whole new list', () => {
      const { hook } = setup({ editing: true });
      act(() => hook.result.current.loadPost({ body: 'Hello', attachments: [image('m-1', 'Whiteboard'), image('m-2')], linkPreview: null, linkPreviewOff: false, poll: null }));
      const [first, second] = hook.result.current.attachments.items;
      act(() => hook.result.current.attachments.remove(second!.key));
      act(() => hook.result.current.attachments.setAltText(first!.key, 'Whiteboard, day two'));
      expect(hook.result.current.attachmentsChanged).toBe(true);
      expect(hook.result.current.status.otherChanges).toBe(true);
      expect(hook.result.current.draft.attachments).toEqual([{ id: 'm-1', altText: 'Whiteboard, day two' }]);
    });

    it('shows a post’s own link preview when it has no attachments', () => {
      const { hook } = setup({ editing: true, source: 'https://example.org/' });
      act(() => hook.result.current.loadPost({ body: 'https://example.org/', attachments: [], linkPreview: preview, linkPreviewOff: false, poll: null }));
      expect(hook.result.current.linkPreview.card).toEqual({ kind: 'preview', preview });
    });
  });
});
