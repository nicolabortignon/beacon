import type { Attachment, LinkPreview } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch } from './api';
import {
  deleteUpload,
  parseAttachment,
  parseAttachmentKind,
  parseLinkPreview,
  parseLinkPreviewResponse,
  parseMediaUrls,
  requestLinkPreview,
  serverPath,
  uploadAttachment,
  type UploadTransport,
} from './mediaApi';

const photo: Attachment = {
  id: 'm-1',
  kind: 'image',
  name: 'team.jpg',
  contentType: 'image/jpeg',
  size: 482_113,
  width: 1600,
  height: 1200,
  animated: false,
  placeholder: '1QcSHQRnh493V4dIh4eXh1h4kJUI',
  altText: 'The team at the offsite',
  urls: { full: '/api/v1/media/m-1/full', large: '/api/v1/media/m-1/large', thumb: '/api/v1/media/m-1/thumb' },
};

const file: Attachment = {
  id: 'm-2',
  kind: 'file',
  name: 'budget.pdf',
  contentType: 'application/pdf',
  size: 90_210,
  width: null,
  height: null,
  animated: false,
  placeholder: null,
  altText: '',
  urls: { full: '/api/v1/media/m-2/full', large: null, thumb: null },
};

const preview: LinkPreview = {
  url: 'https://example.com/launch',
  title: 'We launched',
  description: 'All about it',
  siteName: 'Example',
  image: { url: '/api/v1/media/m-3/large', width: 1200, height: 630, placeholder: null },
};

describe('attachments', () => {
  it('reads images and files exactly as the contract describes them', () => {
    expect(parseAttachment(photo)).toEqual(photo);
    expect(parseAttachment(file)).toEqual(file);
    expect(parseAttachment({ ...photo, animated: true })?.animated).toBe(true);
  });

  it('reads a kind from a newer server as a file, which is only ever downloaded', () => {
    expect(parseAttachmentKind('video')).toBe('file');
    expect(parseAttachment({ ...photo, kind: 'video' })?.kind).toBe('file');
    expect(parseAttachment({ ...photo, animated: 'yes' })?.animated).toBe(false);
  });

  it('rejects attachments without the fields screens rely on', () => {
    for (const malformed of [
      null,
      { ...photo, id: 1 },
      { ...photo, name: null },
      { ...photo, contentType: undefined },
      { ...photo, size: -1 },
      { ...photo, size: '482113' },
      { ...photo, width: 1.5 },
      { ...photo, height: '1200' },
      { ...photo, placeholder: 42 },
      { ...photo, altText: null },
      { ...photo, urls: null },
      { ...photo, urls: { large: '/api/v1/media/m-1/large', thumb: null } },
    ]) {
      expect(parseAttachment(malformed), JSON.stringify(malformed)).toBeUndefined();
    }
  });
});

describe('media paths', () => {
  it('accepts paths on the server', () => {
    expect(serverPath('/api/v1/media/m-1/large')).toBe('/api/v1/media/m-1/large');
    expect(parseMediaUrls(photo.urls)).toEqual(photo.urls);
  });

  it('refuses anything that could send the session token to another host', () => {
    for (const elsewhere of [
      'https://elsewhere.example/steal',
      '//elsewhere.example/steal',
      '/\\elsewhere.example/steal',
      '/\t/elsewhere.example/steal',
      '/\n/elsewhere.example/steal',
      'api/v1/media/m-1/full',
      '',
      7,
      null,
    ]) {
      expect(serverPath(elsewhere), JSON.stringify(elsewhere)).toBeUndefined();
    }
    expect(parseMediaUrls({ ...photo.urls, thumb: '//elsewhere.example/t' })).toBeUndefined();
    expect(parseAttachment({ ...photo, urls: { ...photo.urls, full: 'https://elsewhere.example/f' } })).toBeUndefined();
  });
});

describe('link previews', () => {
  it('reads a preview exactly as the contract describes it, with or without text and an image', () => {
    expect(parseLinkPreview(preview)).toEqual(preview);
    const bare: LinkPreview = { url: 'http://example.com/', title: null, description: null, siteName: null, image: null };
    expect(parseLinkPreview(bare)).toEqual(bare);
  });

  it('rejects previews that open anything but a web address, or carry an image from elsewhere', () => {
    for (const malformed of [
      null,
      { ...preview, url: 'javascript:alert(1)' },
      { ...preview, url: 'mailto:someone@example.com' },
      { ...preview, url: '/api/v1/posts' },
      { ...preview, url: 'https://example.com/a b' },
      { ...preview, title: 5 },
      { ...preview, description: {} },
      { ...preview, siteName: [] },
      { ...preview, image: { ...preview.image, url: 'https://elsewhere.example/i.png' } },
      { ...preview, image: { ...preview.image, width: -1 } },
      { ...preview, image: 'https://example.com/i.png' },
    ]) {
      expect(parseLinkPreview(malformed), JSON.stringify(malformed)).toBeUndefined();
    }
  });

  it('reads the link-preview answer, where null means there is no preview', () => {
    expect(parseLinkPreviewResponse({ preview })).toEqual({ preview });
    expect(parseLinkPreviewResponse({ preview: null })).toEqual({ preview: null });
    expect(parseLinkPreviewResponse({})).toBeUndefined();
    expect(parseLinkPreviewResponse({ preview: { ...preview, url: 'ftp://example.com/' } })).toBeUndefined();
  });
});

const BASE = 'https://beacon.example.com';

function fakeFetch(status: number, body?: unknown) {
  return vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
}

describe('uploadAttachment', () => {
  const api = createApiClient({ baseUrl: BASE, token: 'tok_123', userAgent: 'Beacon/0.0.4 (iOS 18.2; iPhone)' });
  const source = { uri: 'file:///cache/uploads/1/team.jpg', mimeType: 'image/jpeg' };
  const upload: Attachment = { ...photo, altText: '' };

  it('posts the file to /uploads with the bearer token and reports progress', async () => {
    const transport = vi.fn<UploadTransport>(async (request) => {
      request.onProgress(50, 100);
      request.onProgress(100, 100);
      return { status: 201, headers: {}, body: JSON.stringify(upload) };
    });
    const onProgress = vi.fn();
    const result = await uploadAttachment(api, transport, source, { onProgress, signal: new AbortController().signal });

    expect(result).toEqual({ ok: true, data: upload });
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0]![0]).toMatchObject({
      url: `${BASE}/api/v1/uploads`,
      fileUri: source.uri,
      mimeType: 'image/jpeg',
      headers: { Accept: 'application/json', Authorization: 'Bearer tok_123', 'User-Agent': 'Beacon/0.0.4 (iOS 18.2; iPhone)' },
    });
    expect(onProgress.mock.calls).toEqual([[0.5], [1]]);
  });

  it('turns refusals into typed errors: too large, storage full, unreadable, malformed', async () => {
    const refuse = (status: number, body = '') => vi.fn<UploadTransport>(async () => ({ status, headers: {}, body }));
    const signal = new AbortController().signal;
    expect(await uploadAttachment(api, refuse(413, '{"code":"upload_too_large"}'), source, { signal })).toMatchObject({
      ok: false,
      error: { kind: 'http', status: 413, code: 'upload_too_large' },
    });
    expect(await uploadAttachment(api, refuse(507, '{"code":"storage_full"}'), source, { signal })).toMatchObject({
      ok: false,
      error: { kind: 'http', status: 507, code: 'storage_full' },
    });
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

  it('doesn’t start when already cancelled', async () => {
    const transport = vi.fn<UploadTransport>(async () => ({ status: 201, headers: {}, body: JSON.stringify(upload) }));
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await uploadAttachment(api, transport, source, { signal: cancelled.signal })).toEqual({ ok: false, error: { kind: 'aborted' } });
    expect(transport).not.toHaveBeenCalled();
  });

  it('deletes an upload the server finished after it was cancelled, instead of handing it over', async () => {
    const fetch = fakeFetch(204);
    const client = createApiClient({ baseUrl: BASE, token: 't', fetch });
    const late = new AbortController();
    const lateTransport: UploadTransport = async () => {
      late.abort();
      return { status: 201, headers: {}, body: JSON.stringify(upload) };
    };
    expect(await uploadAttachment(client, lateTransport, source, { signal: late.signal })).toEqual({ ok: false, error: { kind: 'aborted' } });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(fetch.mock.calls[0]![0]).toBe(`${BASE}/api/v1/uploads/m-1`);
    expect(fetch.mock.calls[0]![1].method).toBe('DELETE');
  });

  it('asks nothing more of the server when a cancelled upload was refused anyway', async () => {
    const fetch = fakeFetch(204);
    const client = createApiClient({ baseUrl: BASE, token: 't', fetch });
    const late = new AbortController();
    const refused: UploadTransport = async () => {
      late.abort();
      return { status: 413, headers: {}, body: '{"code":"upload_too_large"}' };
    };
    expect(await uploadAttachment(client, refused, source, { signal: late.signal })).toEqual({ ok: false, error: { kind: 'aborted' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('ends the session when the server rejects the token', async () => {
    const onUnauthorized = vi.fn();
    const client = createApiClient({ baseUrl: BASE, token: 'old', onUnauthorized });
    const transport: UploadTransport = async () => ({ status: 401, headers: {}, body: '{"code":"unauthorized"}' });
    await uploadAttachment(client, transport, source, { signal: new AbortController().signal });
    expect(onUnauthorized).toHaveBeenCalledWith('old', 'unauthorized');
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
    expect(await requestLinkPreview(api, 'https://example.com/launch')).toEqual({ ok: true, data: { preview } });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${BASE}/api/v1/link-previews`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body!)).toEqual({ url: 'https://example.com/launch' });
  });

  it('treats a malformed answer as an invalid response', async () => {
    const api = createApiClient({ baseUrl: BASE, token: 't', fetch: fakeFetch(200, { preview: { url: 'javascript:x' } }) });
    expect(await requestLinkPreview(api, 'https://example.com/')).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
  });
});
