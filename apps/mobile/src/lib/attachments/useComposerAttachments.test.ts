// @vitest-environment jsdom
// useComposerAttachments against a fake server: each upload waits until the test answers it, so
// the tests can look at progress, cancel in flight and check what reaches the server.

import type { Attachment } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch } from '../api';
import type { UploadTransferRequest, UploadTransport } from '../mediaApi';
import type { LocalFile } from './state';
import { useComposerAttachments, type AttachmentDeps, type PickedFile } from './useComposerAttachments';

afterEach(cleanup);

const uploaded = (id: string, kind: 'image' | 'file' = 'image'): Attachment => ({
  id,
  kind,
  name: `${id}.jpg`,
  contentType: kind === 'image' ? 'image/jpeg' : 'application/pdf',
  size: 1000,
  width: kind === 'image' ? 800 : null,
  height: kind === 'image' ? 600 : null,
  animated: false,
  placeholder: null,
  altText: '',
  urls: { full: `/api/v1/media/${id}/full`, large: kind === 'image' ? `/api/v1/media/${id}/large` : null, thumb: null },
});

const picked = (name: string, convert = false): PickedFile => ({
  file: { uri: `file:///picker/${name}`, name, mimeType: convert ? 'image/heic' : 'image/jpeg', kind: 'image', size: 1000, width: 800, height: 600 },
  convert,
});

/** Uploads wait here until the test answers them. */
function fakeServer() {
  const pending: { request: UploadTransferRequest; answer: (status: number, body: unknown) => void; fail: (error: Error) => void }[] = [];
  const transport = vi.fn<UploadTransport>(
    (request) =>
      new Promise((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(new Error('AbortError')));
        pending.push({
          request,
          answer: (status, body) => resolve({ status, headers: {}, body: typeof body === 'string' ? body : JSON.stringify(body) }),
          fail: reject,
        });
      }),
  );
  return { transport, pending };
}

function setup(options: { prepare?: AttachmentDeps['prepare'] } = {}) {
  const server = fakeServer();
  const deletes: string[] = [];
  const fetch = vi.fn<ApiFetch>(async (url, init) => {
    if (init.method === 'DELETE') deletes.push(url);
    return { status: 204, headers: { get: () => null }, text: async () => '' };
  });
  const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 't', fetch });
  const discarded: string[] = [];
  const deps: AttachmentDeps = {
    prepare:
      options.prepare ??
      (async ({ file, convert }, key): Promise<LocalFile> => ({
        ...file,
        uri: `file:///staged/${key}/${convert ? file.name.replace(/\.heic$/i, '.jpg') : file.name}`,
        name: convert ? file.name.replace(/\.heic$/i, '.jpg') : file.name,
        mimeType: 'image/jpeg',
      })),
    transport: server.transport,
    discard: (file) => discarded.push(file.uri),
  };
  const hook = renderHook(() => useComposerAttachments(api, deps));
  return { hook, server, deletes, discarded };
}

/** Lets pending promises (preparation, answers) settle. */
const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe('useComposerAttachments', () => {
  it('prepares picked files, uploads them with progress and keeps what the server answers', async () => {
    const { hook, server } = setup();
    act(() => {
      hook.result.current.add([picked('a.jpg'), picked('b.heic', true)]);
    });
    expect(hook.result.current.items.map((item) => item.status)).toEqual(['preparing', 'preparing']);
    await settle();

    expect(server.pending.map((upload) => upload.request.fileUri)).toEqual([expect.stringMatching(/\/staged\/.+\/a\.jpg$/), expect.stringMatching(/\/staged\/.+\/b\.jpg$/)]);
    act(() => server.pending[0]!.request.onProgress(30, 100));
    expect(hook.result.current.items[0]).toMatchObject({ status: 'uploading', progress: 0.3 });
    expect(hook.result.current.summary).toMatchObject({ pending: 2, done: 0 });

    server.pending[0]!.answer(201, uploaded('m-a'));
    server.pending[1]!.answer(201, uploaded('m-b'));
    await settle();
    expect(hook.result.current.items.map((item) => item.status)).toEqual(['done', 'done']);
    expect(hook.result.current.inputs).toEqual([
      { id: 'm-a', altText: '' },
      { id: 'm-b', altText: '' },
    ]);
  });

  it('runs two uploads at a time and starts the next when one finishes', async () => {
    const { hook, server } = setup();
    act(() => {
      hook.result.current.add([picked('1.jpg'), picked('2.jpg'), picked('3.jpg')]);
    });
    await settle();
    expect(server.pending).toHaveLength(2);
    expect(hook.result.current.items[2]).toMatchObject({ status: 'queued' });

    server.pending[0]!.answer(201, uploaded('m-1'));
    await settle();
    expect(server.pending).toHaveLength(3);
    expect(hook.result.current.items[2]).toMatchObject({ status: 'uploading' });
  });

  it('takes at most 10, says how many it left out, and deletes the pickers’ copies of those', async () => {
    const { hook, discarded } = setup();
    let dropped = 0;
    act(() => {
      dropped = hook.result.current.add(Array.from({ length: 12 }, (_, index) => picked(`${index}.jpg`)));
    });
    expect(dropped).toBe(2);
    expect(hook.result.current.items).toHaveLength(10);
    expect(hook.result.current.remaining).toBe(0);
    expect(discarded).toEqual(['file:///picker/10.jpg', 'file:///picker/11.jpg']);

    act(() => {
      dropped = hook.result.current.add([picked('late.pdf')]);
    });
    expect(dropped).toBe(1);
    expect(discarded).toContain('file:///picker/late.pdf');
    await settle();
  });

  it('cancels an upload in flight without asking the server to delete anything', async () => {
    const { hook, server, deletes, discarded } = setup();
    act(() => {
      hook.result.current.add([picked('a.jpg')]);
    });
    await settle();
    const { key } = hook.result.current.items[0]!;
    const { signal } = server.pending[0]!.request;

    act(() => hook.result.current.remove(key));
    await settle();
    expect(signal.aborted).toBe(true);
    expect(hook.result.current.items).toEqual([]);
    expect(deletes).toEqual([]);
    expect(discarded).toEqual([expect.stringMatching(/a\.jpg$/)]);
  });

  it('deletes a finished upload that’s removed, but never one already on the post being edited', async () => {
    const { hook, server, deletes } = setup();
    act(() => hook.result.current.load([uploaded('m-old')]));
    act(() => {
      hook.result.current.add([picked('new.jpg')]);
    });
    await settle();
    server.pending[0]!.answer(201, uploaded('m-new'));
    await settle();

    const [existing, added] = hook.result.current.items;
    act(() => hook.result.current.remove(existing!.key));
    act(() => hook.result.current.remove(added!.key));
    await settle();
    expect(deletes).toEqual(['https://beacon.example.com/api/v1/uploads/m-new']);
  });

  it('shows why an upload failed, and uploads again on Retry', async () => {
    const { hook, server } = setup();
    act(() => {
      hook.result.current.add([picked('a.jpg')]);
    });
    await settle();
    server.pending[0]!.fail(new Error('offline'));
    await settle();
    expect(hook.result.current.items[0]).toMatchObject({
      status: 'failed',
      error: { message: 'Couldn’t upload. Check your connection, then try again.', retryable: true },
    });
    expect(hook.result.current.summary.failed).toBe(1);

    act(() => hook.result.current.retry(hook.result.current.items[0]!.key));
    await settle();
    expect(server.pending).toHaveLength(2);
    server.pending[1]!.answer(201, uploaded('m-a'));
    await settle();
    expect(hook.result.current.items[0]).toMatchObject({ status: 'done' });
  });

  it('marks a photo that couldn’t be prepared as failed, without Retry', async () => {
    const { hook, server } = setup({
      prepare: async () => {
        throw new Error('decode failed');
      },
    });
    act(() => {
      hook.result.current.add([picked('a.heic', true)]);
    });
    await settle();
    expect(server.pending).toHaveLength(0);
    expect(hook.result.current.items[0]).toMatchObject({
      status: 'failed',
      error: { message: 'This photo couldn’t be converted to JPEG. Try another one.', retryable: false },
    });
  });

  it('prepares one file at a time, in the order they were picked', async () => {
    const started: string[] = [];
    const finish = new Map<string, () => void>();
    const { hook } = setup({
      prepare: ({ file }, key) =>
        new Promise<LocalFile>((resolve) => {
          started.push(file.name);
          finish.set(file.name, () => resolve({ ...file, uri: `file:///staged/${key}/${file.name}` }));
        }),
    });
    act(() => {
      hook.result.current.add([picked('1.heic', true), picked('2.heic', true), picked('3.heic', true)]);
    });
    await settle();
    expect(started).toEqual(['1.heic']);

    finish.get('1.heic')!();
    await settle();
    expect(started).toEqual(['1.heic', '2.heic']);
    expect(hook.result.current.items.map((item) => item.status)).toEqual(['uploading', 'preparing', 'preparing']);
  });

  it('skips a file removed while it waited to be prepared, and discards one removed while it was', async () => {
    const started: string[] = [];
    const finish = new Map<string, () => void>();
    const { hook, discarded } = setup({
      prepare: ({ file }, key) =>
        new Promise<LocalFile>((resolve) => {
          started.push(file.name);
          finish.set(file.name, () => resolve({ ...file, uri: `file:///staged/${key}/${file.name}` }));
        }),
    });
    act(() => {
      hook.result.current.add([picked('a.heic', true), picked('b.heic', true)]);
    });
    await settle();
    const [first, second] = hook.result.current.items;
    act(() => hook.result.current.remove(second!.key));
    act(() => hook.result.current.remove(first!.key));

    finish.get('a.heic')!();
    await settle();
    expect(started).toEqual(['a.heic']);
    expect(hook.result.current.items).toEqual([]);
    expect(discarded).toContain(`file:///staged/${first!.key}/a.heic`);
  });

  it('stops preparing when the composer closes, and discards what it was preparing', async () => {
    const started: string[] = [];
    const finish = new Map<string, () => void>();
    const { hook, server, discarded } = setup({
      prepare: ({ file }, key) =>
        new Promise<LocalFile>((resolve) => {
          started.push(file.name);
          finish.set(file.name, () => resolve({ ...file, uri: `file:///staged/${key}/${file.name}` }));
        }),
    });
    act(() => {
      hook.result.current.add([picked('a.heic', true), picked('b.heic', true)]);
    });
    await settle();
    const { key } = hook.result.current.items[0]!;

    hook.unmount();
    finish.get('a.heic')!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(['a.heic']);
    expect(server.pending).toHaveLength(0);
    expect(discarded).toContain(`file:///staged/${key}/a.heic`);
  });

  it('keeps descriptions with their items', async () => {
    const { hook, server } = setup();
    act(() => {
      hook.result.current.add([picked('a.jpg')]);
    });
    await settle();
    act(() => hook.result.current.setAltText(hook.result.current.items[0]!.key, 'The team\nat the offsite'));
    server.pending[0]!.answer(201, uploaded('m-a'));
    await settle();
    expect(hook.result.current.inputs).toEqual([{ id: 'm-a', altText: 'The team at the offsite' }]);
  });

  it('cleans up when the composer closes without posting: stops uploads and deletes finished ones', async () => {
    const { hook, server, deletes } = setup();
    act(() => {
      hook.result.current.add([picked('a.jpg'), picked('b.jpg')]);
    });
    await settle();
    server.pending[0]!.answer(201, uploaded('m-a'));
    await settle();
    const { signal } = server.pending[1]!.request;

    hook.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(signal.aborted).toBe(true);
    expect(deletes).toEqual(['https://beacon.example.com/api/v1/uploads/m-a']);
  });

  it('leaves the uploads alone while the post is being sent or once it has been', async () => {
    const { hook, server, deletes } = setup();
    act(() => {
      hook.result.current.add([picked('a.jpg')]);
    });
    await settle();
    server.pending[0]!.answer(201, uploaded('m-a'));
    await settle();

    act(() => hook.result.current.keepUploads(true));
    hook.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deletes).toEqual([]);
  });

  it('starts empty again once a chat message has taken its uploads, leaving them on the server', async () => {
    const { hook, server, deletes, discarded } = setup();
    act(() => {
      hook.result.current.add([picked('a.jpg'), picked('b.jpg')]);
    });
    await settle();
    server.pending[0]!.answer(201, uploaded('m-a'));
    server.pending[1]!.answer(201, uploaded('m-b'));
    await settle();

    act(() => hook.result.current.clearSent());
    expect(hook.result.current.items).toEqual([]);
    expect(hook.result.current.remaining).toBe(10);
    // The device copies go; the uploads are the message's now.
    expect(discarded.map((uri) => uri.split('/').pop()).sort()).toEqual(['a.jpg', 'b.jpg']);
    hook.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deletes).toEqual([]);
  });

  it('keeps working after clearing: a new pick uploads, and closing deletes only that one', async () => {
    const { hook, server, deletes } = setup();
    act(() => {
      hook.result.current.add([picked('a.jpg')]);
    });
    await settle();
    server.pending[0]!.answer(201, uploaded('m-a'));
    await settle();
    act(() => hook.result.current.clearSent());

    act(() => {
      hook.result.current.add([picked('c.jpg')]);
    });
    await settle();
    server.pending[1]!.answer(201, uploaded('m-c'));
    await settle();
    expect(hook.result.current.inputs).toEqual([{ id: 'm-c', altText: '' }]);
    hook.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deletes).toEqual(['https://beacon.example.com/api/v1/uploads/m-c']);
  });
});
