import type { Attachment, LinkPreview } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch } from './api';
import {
  deleteUpload,
  parseAttachment,
  parseLinkPreview,
  parseLinkPreviewResponse,
  requestLinkPreview,
  uploadAttachment,
  type UploadTransport,
} from './mediaApi';

const BASE = 'https://beacon.example.com';
const ID = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';

const photo: Attachment = {
  id: ID,
  kind: 'image',
  name: 'IMG_0001.jpg',
  contentType: 'image/jpeg',
  size: 2_345_678,
  width: 4032,
  height: 3024,
  animated: false,
  placeholder: '1QcSHQRnh493V4dIh4eXh1h4kJUI',
  altText: '',
  urls: { full: `/api/v1/media/${ID}/full`, large: `/api/v1/media/${ID}/large`, thumb: `/api/v1/media/${ID}/thumb` },
};

const pdf: Attachment = {
  id: 'f-1',
  kind: 'file',
  name: 'Quarterly report.pdf',
  contentType: 'application/pdf',
  size: 88_000,
  width: null,
  height: null,
  animated: false,
  placeholder: null,
  altText: '',
  urls: { full: '/api/v1/media/f-1/full', large: null, thumb: null },
};

const preview: LinkPreview = {
  url: 'https://example.org/article',
  title: 'An article',
  description: 'What it says',
  siteName: 'Example',
  image: { url: `/api/v1/media/${ID}/large`, width: 1200, height: 630, placeholder: null },
};

function fakeFetch(status: number, body?: unknown) {
  return vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
}

describe('parseAttachment', () => {
  it('reads images and files as the contract describes them', () => {
    expect(parseAttachment(photo)).toEqual(photo);
    expect(parseAttachment(pdf)).toEqual(pdf);
    expect(parseAttachment({ ...photo, animated: true, placeholder: null, altText: 'A whiteboard' })).toEqual({
      ...photo,
      animated: true,
      placeholder: null,
      altText: 'A whiteboard',
    });
  });

  it('refuses anything malformed rather than guessing', () => {
    const malformed: unknown[] = [
      null,
      'photo',
      { ...photo, id: '' },
      { ...photo, kind: 'video' },
      { ...photo, name: 7 },
      { ...photo, contentType: undefined },
      { ...photo, size: -1 },
      { ...photo, size: 1.5 },
      { ...photo, size: '12' },
      { ...photo, width: 0 },
      { ...photo, height: 'tall' },
      { ...photo, animated: 'no' },
      { ...photo, placeholder: 5 },
      { ...photo, altText: null },
      { ...photo, urls: null },
      { ...photo, urls: { ...photo.urls, full: null } },
    ];
    for (const value of malformed) expect(parseAttachment(value), JSON.stringify(value)).toBeUndefined();
  });

  it('refuses media URLs that aren’t paths to the server’s media', () => {
    expect(parseAttachment({ ...photo, urls: { ...photo.urls, large: 'https://tracker.example/pixel.gif' } })).toBeUndefined();
    expect(parseAttachment({ ...photo, urls: { ...photo.urls, full: '//cdn.example/x' } })).toBeUndefined();
  });
});

describe('parseLinkPreview', () => {
  it('reads a preview with or without an image and optional text', () => {
    expect(parseLinkPreview(preview)).toEqual(preview);
    const bare = { url: 'http://example.org/', title: null, description: null, siteName: null, image: null };
    expect(parseLinkPreview(bare)).toEqual(bare);
  });

  it('refuses previews that link anywhere but http(s), or carry malformed fields', () => {
    const malformed: unknown[] = [
      { ...preview, url: 'javascript:alert(1)' },
      { ...preview, url: 'mailto:someone@example.org' },
      { ...preview, url: 'https://example.org/a b' },
      { ...preview, title: 3 },
      { ...preview, image: { ...preview.image, url: 'https://example.org/og.png' } },
      { ...preview, image: { ...preview.image, width: 0 } },
    ];
    for (const value of malformed) expect(parseLinkPreview(value), JSON.stringify(value)).toBeUndefined();
  });

  it('reads the link-preview answer, where null means there is no preview', () => {
    expect(parseLinkPreviewResponse({ preview })).toEqual({ preview });
    expect(parseLinkPreviewResponse({ preview: null })).toEqual({ preview: null });
    expect(parseLinkPreviewResponse({})).toBeUndefined();
    expect(parseLinkPreviewResponse({ preview: { url: 'ftp://x' } })).toBeUndefined();
  });
});

describe('uploadAttachment', () => {
  const api = createApiClient({ baseUrl: BASE, token: 'tok_123', userAgent: 'Beacon/0.0.4 (iOS 18.2; iPhone)' });
  const source = { uri: 'file:///cache/uploads/1/IMG_0001.jpg', mimeType: 'image/jpeg' };

  it('posts the file to /uploads with the bearer token and reports progress', async () => {
    const transport = vi.fn<UploadTransport>(async (request) => {
      request.onProgress(50, 100);
      request.onProgress(100, 100);
      return { status: 201, headers: {}, body: JSON.stringify(photo) };
    });
    const onProgress = vi.fn();
    const result = await uploadAttachment(api, transport, source, { onProgress, signal: new AbortController().signal });

    expect(result).toEqual({ ok: true, data: photo });
    expect(transport).toHaveBeenCalledOnce();
    const request = transport.mock.calls[0]![0];
    expect(request).toMatchObject({
      url: `${BASE}/api/v1/uploads`,
      fileUri: source.uri,
      mimeType: 'image/jpeg',
      headers: { Accept: 'application/json', Authorization: 'Bearer tok_123', 'User-Agent': 'Beacon/0.0.4 (iOS 18.2; iPhone)' },
    });
    expect(onProgress.mock.calls).toEqual([[0.5], [1]]);
  });

  it('turns refusals into typed errors, with the size limit and full storage by status', async () => {
    const refuse = (status: number, body = '') => vi.fn<UploadTransport>(async () => ({ status, headers: {}, body }));
    const signal = new AbortController().signal;
    expect(await uploadAttachment(api, refuse(413), source, { signal })).toMatchObject({ ok: false, error: { kind: 'http', status: 413 } });
    expect(await uploadAttachment(api, refuse(507), source, { signal })).toMatchObject({ ok: false, error: { kind: 'http', status: 507 } });
    const unreadable = JSON.stringify({ code: 'validation_failed', errors: [{ field: 'file', message: 'This image couldn’t be read. Try another file.' }] });
    expect(await uploadAttachment(api, refuse(422, unreadable), source, { signal })).toMatchObject({
      ok: false,
      error: { code: 'validation_failed', fieldErrors: [{ field: 'file', message: 'This image couldn’t be read. Try another file.' }] },
    });
    expect(await uploadAttachment(api, refuse(201, '{"id":"x"}'), source, { signal })).toEqual({ ok: false, error: { kind: 'invalid-response', status: 201 } });
  });

  it('reads headers in any case, such as Retry-After from the rate limit', async () => {
    const transport: UploadTransport = async () => ({ status: 429, headers: { 'retry-after': '30' }, body: '' });
    expect(await uploadAttachment(api, transport, source, { signal: new AbortController().signal })).toMatchObject({
      ok: false,
      error: { status: 429, retryAfterSeconds: 30 },
    });
  });

  it('reports a cancelled upload as aborted and a failed one as a network error', async () => {
    const controller = new AbortController();
    const cancelled: UploadTransport = async () => {
      controller.abort();
      throw new Error('AbortError');
    };
    expect(await uploadAttachment(api, cancelled, source, { signal: controller.signal })).toEqual({ ok: false, error: { kind: 'aborted' } });

    const offline: UploadTransport = async () => Promise.reject(new Error('The Internet connection appears to be offline.'));
    expect(await uploadAttachment(api, offline, source, { signal: new AbortController().signal })).toEqual({ ok: false, error: { kind: 'network' } });
  });

  it('doesn’t start when already cancelled, and drops an answer that arrives after cancelling', async () => {
    const transport = vi.fn<UploadTransport>(async () => ({ status: 201, headers: {}, body: JSON.stringify(photo) }));
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await uploadAttachment(api, transport, source, { signal: cancelled.signal })).toEqual({ ok: false, error: { kind: 'aborted' } });
    expect(transport).not.toHaveBeenCalled();

    const late = new AbortController();
    const lateTransport: UploadTransport = async () => {
      late.abort();
      return { status: 201, headers: {}, body: JSON.stringify(photo) };
    };
    expect(await uploadAttachment(api, lateTransport, source, { signal: late.signal })).toEqual({ ok: false, error: { kind: 'aborted' } });
  });

  it('ends the session when the server rejects the token', async () => {
    const onUnauthorized = vi.fn();
    const client = createApiClient({ baseUrl: BASE, token: 'old', onUnauthorized });
    const transport: UploadTransport = async () => ({ status: 401, headers: {}, body: '{"code":"unauthorized"}' });
    await uploadAttachment(client, transport, source, { signal: new AbortController().signal });
    expect(onUnauthorized).toHaveBeenCalledWith('old');
  });
});

describe('deleteUpload', () => {
  it('removes one of the person’s unattached uploads', async () => {
    const fetch = fakeFetch(204);
    const api = createApiClient({ baseUrl: BASE, token: 't', fetch });
    expect(await deleteUpload(api, 'a/b')).toEqual({ ok: true, data: undefined });
    expect(fetch.mock.calls[0]![0]).toBe(`${BASE}/api/v1/uploads/a%2Fb`);
    expect(fetch.mock.calls[0]![1].method).toBe('DELETE');
  });
});

describe('requestLinkPreview', () => {
  it('asks the server for the link’s preview and parses the answer', async () => {
    const fetch = fakeFetch(200, { preview });
    const api = createApiClient({ baseUrl: BASE, token: 't', fetch });
    expect(await requestLinkPreview(api, 'https://example.org/article')).toEqual({ ok: true, data: { preview } });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${BASE}/api/v1/link-previews`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body!)).toEqual({ url: 'https://example.org/article' });
  });

  it('treats a malformed answer as an invalid response', async () => {
    const api = createApiClient({ baseUrl: BASE, token: 't', fetch: fakeFetch(200, { preview: { url: 'javascript:x' } }) });
    expect(await requestLinkPreview(api, 'https://example.org/')).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
  });
});
