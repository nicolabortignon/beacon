// Sharing a file attachment, against stand-ins for expo-file-system and expo-sharing: the download
// carries the token, lands under the file's own name, isn't repeated for a file already here, and a
// refusal is read like any other answer.

import type { Attachment } from '@beacon/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api';

const fakes = vi.hoisted(() => ({
  disk: new Map<string, number>(),
  downloads: [] as { url: string; target: string; options: Record<string, unknown> }[],
  downloadError: null as Error | null,
  shared: [] as { uri: string; options: unknown }[],
  canShare: true,
}));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

vi.mock('expo-sharing', () => ({
  isAvailableAsync: async () => fakes.canShare,
  shareAsync: async (uri: string, options: unknown) => {
    fakes.shared.push({ uri, options });
  },
}));

vi.mock('expo-file-system', () => {
  const join = (parts: unknown[]) => {
    const [first = '', ...rest] = parts.map((part) => (typeof part === 'string' ? part : (part as { uri: string }).uri));
    return [first.replace(/\/+$/, ''), ...rest.map((part) => part.replace(/^\/+|\/+$/g, ''))].join('/');
  };
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    create() {}
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return fakes.disk.has(this.uri);
    }
    get size() {
      return fakes.disk.get(this.uri) ?? 0;
    }
    static async downloadFileAsync(url: string, target: File, options: Record<string, unknown>) {
      fakes.downloads.push({ url, target: target.uri, options });
      if (fakes.downloadError !== null) throw fakes.downloadError;
      (options.onProgress as (data: { bytesWritten: number; totalBytes: number }) => void)({ bytesWritten: 44_000, totalBytes: 88_000 });
      fakes.disk.set(target.uri, 88_000);
      return target;
    }
  }
  return { Directory, File, Paths: { cache: new Directory('file:///cache') } };
});

const { shareAttachment, statusFromDownloadError } = await import('./download');

const pdf: Attachment = {
  id: 'm-2',
  kind: 'file',
  name: 'Quarterly report.pdf',
  contentType: 'application/pdf',
  size: 88_000,
  width: null,
  height: null,
  animated: false,
  placeholder: null,
  altText: '',
  urls: { full: '/api/v1/media/m-2/full', large: null, thumb: null },
};

const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok_123', userAgent: 'Beacon/0.0.4 (iOS 18.2; iPhone)' });

beforeEach(() => {
  fakes.disk.clear();
  fakes.downloads.length = 0;
  fakes.shared.length = 0;
  fakes.downloadError = null;
  fakes.canShare = true;
});

describe('statusFromDownloadError', () => {
  it('finds the status in either platform’s message', () => {
    expect(statusFromDownloadError(new Error('response has status 404'))).toBe(404);
    expect(statusFromDownloadError(new Error('response has status: 401'))).toBe(401);
    expect(statusFromDownloadError(new Error('The Internet connection appears to be offline.'))).toBeNull();
    expect(statusFromDownloadError(undefined)).toBeNull();
  });
});

describe('shareAttachment', () => {
  it('downloads the file with the token, under its own name, then opens the share sheet', async () => {
    const onProgress = vi.fn();
    expect(await shareAttachment(api, pdf, { onProgress })).toEqual({ ok: true });
    expect(fakes.downloads).toEqual([
      {
        url: 'https://beacon.example.com/api/v1/media/m-2/full?download=1',
        target: 'file:///cache/beacon-downloads/m-2/Quarterly report.pdf',
        options: expect.objectContaining({ headers: { Authorization: 'Bearer tok_123', 'User-Agent': 'Beacon/0.0.4 (iOS 18.2; iPhone)' }, idempotent: true }),
      },
    ]);
    expect(onProgress).toHaveBeenCalledWith(0.5);
    expect(fakes.shared).toEqual([{ uri: 'file:///cache/beacon-downloads/m-2/Quarterly report.pdf', options: { dialogTitle: 'Quarterly report.pdf' } }]);
  });

  it('shares a file it already has whole without downloading it again', async () => {
    fakes.disk.set('file:///cache/beacon-downloads/m-2/Quarterly report.pdf', 88_000);
    await shareAttachment(api, pdf);
    expect(fakes.downloads).toEqual([]);
    expect(fakes.shared).toHaveLength(1);
  });

  it('reports a refused download like any other answer, ending the session on a rejected token', async () => {
    fakes.downloadError = new Error('response has status 404');
    expect(await shareAttachment(api, pdf)).toMatchObject({ ok: false, reason: 'download', error: { kind: 'http', status: 404 } });

    const onUnauthorized = vi.fn();
    fakes.downloadError = new Error('response has status 401');
    await shareAttachment(createApiClient({ baseUrl: 'https://beacon.example.com', token: 'old', onUnauthorized }), pdf);
    expect(onUnauthorized).toHaveBeenCalledWith('old');

    fakes.downloadError = new Error('offline');
    expect(await shareAttachment(api, pdf)).toEqual({ ok: false, reason: 'download', error: { kind: 'network' } });
    expect(fakes.shared).toEqual([]);
  });

  it('says when the device can’t share, and never fetches an address off the server', async () => {
    fakes.canShare = false;
    expect(await shareAttachment(api, pdf)).toEqual({ ok: false, reason: 'unavailable' });
    expect(await shareAttachment(api, { ...pdf, urls: { ...pdf.urls, full: 'https://elsewhere.example/x.pdf' } })).toEqual({ ok: false, reason: 'unsafe' });
  });
});
