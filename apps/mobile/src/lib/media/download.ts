// Opening a file attachment: download it with the session token into the cache, under its own
// name, then hand it to the system share sheet (Save to Files, AirDrop, open in an app). Files are
// never shown inline. One file at a time, across every row: Android refuses a second share sheet
// while one is open. Once the sheet closes, iOS is done with the file and it's deleted; on Android
// the app it went to may still be reading it, so it stays until it ages out (caches.ts) and is
// shared again without another download meanwhile. Signing out deletes every download.

import type { Attachment } from '@beacon/core';
import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import type { ApiClient, ApiError } from '../api';
import { uploadFileName } from '../attachments/files';
import { deleteQuietly, downloadFolder, sweepDownloads } from './caches';
import { downloadRequest } from './urls';

export type ShareResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'download'; readonly error: ApiError }
  /** The device can't share files (no share sheet). */
  | { readonly ok: false; readonly reason: 'unavailable' }
  /** The share sheet didn't open, such as while another app's share is still in progress. */
  | { readonly ok: false; readonly reason: 'share' }
  /** The attachment's address isn't on the server. Parsing refuses those, so this shouldn't happen. */
  | { readonly ok: false; readonly reason: 'unsafe' };

/** The HTTP status in a failed download's message ("response has status 404"), or null without one. */
export function statusFromDownloadError(error: unknown): number | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const match = /status:?\s*(\d{3})\b/.exec(message);
  return match === null ? null : Number(match[1]);
}

export interface ShareOptions {
  /** 0–1, while downloading. */
  readonly onProgress?: (fraction: number) => void;
  readonly signal?: AbortSignal;
}

/** Read through a call, so a check before an `await` doesn't narrow the one after it. */
const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

/** The share in progress, if any: the next one starts once it has finished. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Downloads the file (unless it's already here whole) and opens the share sheet for it, after any
 * share already under way. Never rejects: every failure is a ShareResult.
 */
export function shareAttachment(api: ApiClient, attachment: Attachment, options: ShareOptions = {}): Promise<ShareResult> {
  const share = queue.then(() => shareNow(api, attachment, options)).catch((): ShareResult => ({ ok: false, reason: 'share' }));
  queue = share;
  return share;
}

async function shareNow(api: ApiClient, attachment: Attachment, options: ShareOptions): Promise<ShareResult> {
  if (isAborted(options.signal)) return { ok: false, reason: 'download', error: { kind: 'aborted' } };
  const request = downloadRequest(api, attachment.urls.full);
  if (request === null) return { ok: false, reason: 'unsafe' };
  const directory = downloadFolder(attachment.id);
  sweepDownloads(Date.now(), directory.name);
  const target = new File(directory, uploadFileName(attachment.name, 'file'));

  if (!(target.exists && target.size === attachment.size)) {
    try {
      directory.create({ intermediates: true, idempotent: true });
      await File.downloadFileAsync(request.uri, target, {
        headers: { ...request.headers },
        idempotent: true,
        signal: options.signal,
        onProgress: ({ bytesWritten, totalBytes }) => {
          const total = totalBytes > 0 ? totalBytes : attachment.size;
          if (total > 0) options.onProgress?.(Math.min(1, bytesWritten / total));
        },
      });
    } catch (error) {
      // Nothing was handed over: what had arrived goes.
      deleteQuietly(directory);
      if (isAborted(options.signal)) return { ok: false, reason: 'download', error: { kind: 'aborted' } };
      const status = statusFromDownloadError(error);
      if (status === null) return { ok: false, reason: 'download', error: { kind: 'network' } };
      // Read like any other answer, so a rejected token ends the session here too.
      const answer = api.readResponse({ status, headers: { get: () => null }, text: '' });
      return answer.ok ? { ok: false, reason: 'download', error: { kind: 'invalid-response', status } } : { ok: false, reason: 'download', error: answer.error };
    }
  }

  try {
    if (!(await Sharing.isAvailableAsync())) return { ok: false, reason: 'unavailable' };
    // On iOS the file's own extension says what it is; a MIME type would add a second extension.
    await Sharing.shareAsync(target.uri, { dialogTitle: attachment.name, ...(Platform.OS === 'android' ? { mimeType: attachment.contentType } : {}) });
    return { ok: true };
  } catch {
    return { ok: false, reason: 'share' };
  } finally {
    if (Platform.OS === 'ios') deleteQuietly(directory);
  }
}
