// Sharing a file attachment, against stand-ins for expo-file-system, expo-sharing and the app state:
// the download carries the token, lands under the file's own name, isn't repeated for a file already
// here, and a refusal is read like any other answer. Downloads run side by side; only the share
// sheets take turns, and on Android a sheet that never reports closing stops holding up the others
// once the app is back in the foreground. Once shared, the file is deleted (iOS) or left to age out
// (Android).

import type { Attachment } from '@beacon/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api';
import type { ShareStage } from './download';

const fakes = vi.hoisted(() => ({
  disk: new Map<string, number>(),
  downloads: [] as { url: string; target: string; options: Record<string, unknown> }[],
  downloadError: null as Error | null,
  shared: [] as { uri: string; options: unknown }[],
  /** What the share sheet does once it has been recorded; resolves when it closes. */
  sheet: (): Promise<void> => Promise.resolve(),
  canShare: (): Promise<boolean> => Promise.resolve(true),
  platform: { OS: 'ios' },
  appState: new Set<(state: string) => void>(),
  sweeps: [] as { now: number; keep: string[] }[],
}));

vi.mock('react-native', () => ({
  Platform: fakes.platform,
  AppState: {
    addEventListener: (_event: 'change', listener: (state: string) => void) => {
      fakes.appState.add(listener);
      return { remove: () => fakes.appState.delete(listener) };
    },
  },
}));

vi.mock('expo-sharing', () => ({
  isAvailableAsync: () => fakes.canShare(),
  shareAsync: async (uri: string, options: unknown) => {
    fakes.shared.push({ uri, options });
    await fakes.sheet();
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
    get name() {
      return this.uri.split('/').pop() ?? '';
    }
    get exists() {
      return [...fakes.disk.keys()].some((uri) => uri.startsWith(`${this.uri}/`));
    }
    create() {}
    delete() {
      for (const uri of [...fakes.disk.keys()]) if (uri.startsWith(`${this.uri}/`)) fakes.disk.delete(uri);
    }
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
      if (fakes.downloadError !== null) {
        // What had arrived when it failed.
        fakes.disk.set(target.uri, 1_000);
        throw fakes.downloadError;
      }
      (options.onProgress as (data: { bytesWritten: number; totalBytes: number }) => void)({ bytesWritten: 44_000, totalBytes: 88_000 });
      fakes.disk.set(target.uri, 88_000);
      return target;
    }
  }
  return { Directory, File, Paths: { cache: new Directory('file:///cache') } };
});

vi.mock('./caches', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./caches')>()),
  sweepDownloads: (now: number, keep: readonly string[] = []) => {
    fakes.sweeps.push({ now, keep: [...keep] });
  },
}));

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
const rota: Attachment = { ...pdf, id: 'm-3', name: 'Rota.xlsx', urls: { full: '/api/v1/media/m-3/full', large: null, thumb: null } };

const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok_123', userAgent: 'Beacon/0.0.4 (iOS 18.2; iPhone)' });

const DOWNLOADED = 'file:///cache/beacon-downloads/m-2/Quarterly report.pdf';
const ROTA = 'file:///cache/beacon-downloads/m-3/Rota.xlsx';

beforeEach(() => {
  fakes.disk.clear();
  fakes.downloads.length = 0;
  fakes.shared.length = 0;
  fakes.sweeps.length = 0;
  fakes.appState.clear();
  fakes.downloadError = null;
  fakes.sheet = () => Promise.resolve();
  fakes.canShare = () => Promise.resolve(true);
  fakes.platform.OS = 'ios';
});

/** A promise the test settles. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Lets pending promises run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The app moves to `state`, as AppState reports it. */
const appState = (state: string) => {
  for (const listener of [...fakes.appState]) listener(state);
};

/** What a share reported as it went. */
function stages() {
  const seen: ShareStage[] = [];
  return { seen, onStage: (stage: ShareStage) => seen.push(stage) };
}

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
    const { seen, onStage } = stages();
    expect(await shareAttachment(api, pdf, { onStage })).toEqual({ ok: true });
    expect(fakes.downloads).toEqual([
      {
        url: 'https://beacon.example.com/api/v1/media/m-2/full?download=1',
        target: DOWNLOADED,
        options: expect.objectContaining({ headers: { Authorization: 'Bearer tok_123', 'User-Agent': 'Beacon/0.0.4 (iOS 18.2; iPhone)' }, idempotent: true }),
      },
    ]);
    expect(seen).toEqual([{ kind: 'downloading', progress: 0.5 }, { kind: 'sharing' }]);
    expect(fakes.shared).toEqual([{ uri: DOWNLOADED, options: { dialogTitle: 'Quarterly report.pdf' } }]);
  });

  it('first sweeps downloads that have aged out, keeping this one', async () => {
    await shareAttachment(api, pdf);
    expect(fakes.sweeps).toEqual([{ now: expect.any(Number), keep: ['m-2'] }]);
  });

  it('keeps the downloads of other shares under way out of the sweep', async () => {
    const first = deferred();
    fakes.sheet = () => first.promise;
    const sharingFirst = shareAttachment(api, pdf);
    await flush();
    fakes.sheet = () => Promise.resolve();
    const sharingSecond = shareAttachment(api, rota);
    await flush();
    expect(fakes.sweeps[1]!.keep).toEqual(['m-2', 'm-3']);

    first.resolve();
    await Promise.all([sharingFirst, sharingSecond]);
  });

  it('on iOS, deletes the file once the share sheet has closed', async () => {
    const sheet = deferred();
    fakes.sheet = () => sheet.promise;
    const sharing = shareAttachment(api, pdf);
    await flush();
    expect(fakes.disk.has(DOWNLOADED)).toBe(true);

    sheet.resolve();
    await sharing;
    expect(fakes.disk.has(DOWNLOADED)).toBe(false);
  });

  it('on iOS, keeps a file until the last share of it has finished', async () => {
    const first = deferred();
    fakes.sheet = () => first.promise;
    const sharingFirst = shareAttachment(api, pdf);
    await flush();
    const sharingAgain = shareAttachment(api, pdf);
    await flush();

    fakes.sheet = () => Promise.resolve();
    first.resolve();
    await sharingFirst;
    expect(fakes.disk.has(DOWNLOADED)).toBe(true);
    expect(await sharingAgain).toEqual({ ok: true });
    expect(fakes.disk.has(DOWNLOADED)).toBe(false);
  });

  it('on Android, keeps the file for the app it went to, which may read it later, and gives its type', async () => {
    fakes.platform.OS = 'android';
    await shareAttachment(api, pdf);
    expect(fakes.disk.has(DOWNLOADED)).toBe(true);
    expect(fakes.shared[0]!.options).toEqual({ dialogTitle: 'Quarterly report.pdf', mimeType: 'application/pdf' });
  });

  it('shares a file it already has whole without downloading it again', async () => {
    fakes.platform.OS = 'android';
    fakes.disk.set(DOWNLOADED, 88_000);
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
    expect(onUnauthorized).toHaveBeenCalledWith('old', null);

    fakes.downloadError = new Error('offline');
    expect(await shareAttachment(api, pdf)).toEqual({ ok: false, reason: 'download', error: { kind: 'network' } });
    expect(fakes.shared).toEqual([]);
  });

  it('leaves nothing of a download that failed part way', async () => {
    fakes.platform.OS = 'android';
    fakes.downloadError = new Error('The network connection was lost.');
    await shareAttachment(api, pdf);
    expect(fakes.disk.has(DOWNLOADED)).toBe(false);
  });

  it('says when the device can’t share, and never fetches an address off the server', async () => {
    fakes.canShare = () => Promise.resolve(false);
    expect(await shareAttachment(api, pdf)).toEqual({ ok: false, reason: 'unavailable' });
    expect(await shareAttachment(api, { ...pdf, urls: { ...pdf.urls, full: 'https://elsewhere.example/x.pdf' } })).toEqual({ ok: false, reason: 'unsafe' });
  });

  it('reports a share sheet that won’t open, and the next share still works', async () => {
    fakes.sheet = () => Promise.reject(new Error('SharingInProgressException: Another share request is being processed now.'));
    expect(await shareAttachment(api, pdf)).toEqual({ ok: false, reason: 'share' });

    fakes.canShare = () => Promise.reject(new Error('No activity'));
    expect(await shareAttachment(api, pdf)).toEqual({ ok: false, reason: 'share' });

    fakes.sheet = () => Promise.resolve();
    fakes.canShare = () => Promise.resolve(true);
    expect(await shareAttachment(api, pdf)).toEqual({ ok: true });
  });

  it('downloads side by side, with real progress; only the share sheets take turns, and a file waiting says so', async () => {
    const first = deferred();
    fakes.sheet = () => first.promise;
    const sharingFirst = shareAttachment(api, pdf);
    await flush();
    const second = stages();
    const sharingSecond = shareAttachment(api, rota, { onStage: second.onStage });
    await flush();
    expect(fakes.downloads.map((download) => download.target)).toEqual([DOWNLOADED, ROTA]);
    expect(second.seen).toEqual([{ kind: 'downloading', progress: 0.5 }, { kind: 'waiting' }]);
    expect(fakes.shared).toHaveLength(1);

    fakes.sheet = () => Promise.resolve();
    first.resolve();
    expect(await sharingFirst).toEqual({ ok: true });
    expect(await sharingSecond).toEqual({ ok: true });
    expect(fakes.shared.map((share) => share.uri)).toEqual([DOWNLOADED, ROTA]);
    expect(second.seen.at(-1)).toEqual({ kind: 'sharing' });
  });

  it('drops a share cancelled while it waited for the share sheet', async () => {
    const first = deferred();
    fakes.sheet = () => first.promise;
    const sharingFirst = shareAttachment(api, pdf);
    await flush();
    const controller = new AbortController();
    const sharingSecond = shareAttachment(api, rota, { signal: controller.signal });
    await flush();
    controller.abort();

    first.resolve();
    await sharingFirst;
    expect(await sharingSecond).toEqual({ ok: false, reason: 'download', error: { kind: 'aborted' } });
    expect(fakes.shared.map((share) => share.uri)).toEqual([DOWNLOADED]);
  });

  it('on Android, stops a share sheet that never says it closed from holding up others once the app is back', async () => {
    fakes.platform.OS = 'android';
    fakes.sheet = () => new Promise<void>(() => undefined);
    const sharingFirst = shareAttachment(api, pdf);
    await flush();
    const sharingSecond = shareAttachment(api, rota);
    await flush();
    expect(fakes.shared).toHaveLength(1);

    fakes.sheet = () => Promise.resolve();
    appState('background');
    appState('active');
    expect(await sharingFirst).toEqual({ ok: true });
    expect(await sharingSecond).toEqual({ ok: true });
    expect(fakes.shared.map((share) => share.uri)).toEqual([DOWNLOADED, ROTA]);
  });

  it('on iOS, where the sheet always says when it closes, waits for the sheet whatever the app does', async () => {
    const sheet = deferred();
    fakes.sheet = () => sheet.promise;
    let finished = false;
    const sharing = shareAttachment(api, pdf).then((result) => {
      finished = true;
      return result;
    });
    await flush();
    appState('background');
    appState('active');
    await flush();
    expect(finished).toBe(false);

    sheet.resolve();
    expect(await sharing).toEqual({ ok: true });
  });
});
