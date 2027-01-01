// Opening a file attachment: download it with the session token into the cache, under its own
// name, then hand it to the system share sheet (Save to Files, AirDrop, open in an app). Files are
// never shown inline. Media never changes, so a file already downloaded whole is shared again
// without another download.

import type { Attachment } from '@beacon/core';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import type { ApiClient, ApiError } from '../api';
import { uploadFileName } from '../attachments/files';
import { downloadRequest } from './urls';

export const DOWNLOADS_DIRECTORY = 'beacon-downloads';

export type ShareResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'download'; readonly error: ApiError }
  /** The device can't share files (no share sheet). */
  | { readonly ok: false; readonly reason: 'unavailable' }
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

/** Downloads the file (unless it's already here whole) and opens the share sheet for it. */
export async function shareAttachment(api: ApiClient, attachment: Attachment, options: ShareOptions = {}): Promise<ShareResult> {
  const request = downloadRequest(api, attachment.urls.full);
  if (request === null) return { ok: false, reason: 'unsafe' };
  const directory = new Directory(Paths.cache, DOWNLOADS_DIRECTORY, attachment.id.replace(/[^A-Za-z0-9_-]/g, '-'));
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
      if (options.signal?.aborted === true) return { ok: false, reason: 'download', error: { kind: 'aborted' } };
      const status = statusFromDownloadError(error);
      if (status === null) return { ok: false, reason: 'download', error: { kind: 'network' } };
      // Read like any other answer, so a rejected token ends the session here too.
      const answer = api.readResponse({ status, headers: { get: () => null }, text: '' });
      return answer.ok ? { ok: false, reason: 'download', error: { kind: 'invalid-response', status } } : { ok: false, reason: 'download', error: answer.error };
    }
  }

  if (!(await Sharing.isAvailableAsync())) return { ok: false, reason: 'unavailable' };
  // On iOS the file's own extension says what it is; a MIME type would add a second extension.
  await Sharing.shareAsync(target.uri, { dialogTitle: attachment.name, ...(Platform.OS === 'android' ? { mimeType: attachment.contentType } : {}) });
  return { ok: true };
}
