// Opening a file attachment: download it with the session token into the cache, under its own
// name, then hand it to the system share sheet (Save to Files, AirDrop, open in an app). Files are
// never shown inline.
//
// Downloads run side by side, with their progress. The share sheets take turns, since Android
// refuses a second one while one is open; a file ready while another's sheet is open waits, and
// says so. On Android the sheet is another app's screen, and a sheet that never reports closing
// stops holding up the others once the app is back in the foreground. iOS always reports it.
//
// Once its sheet closes, iOS is done with the file and it's deleted (after the last share of it, if
// it's being shared twice). On Android the app it went to may still be reading it, so it stays
// until it ages out (caches.ts) and is shared again without another download meanwhile. Signing out
// deletes every download.

import type { Attachment } from '@beacon/core';
import { File, type Directory } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { AppState, Platform } from 'react-native';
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

/** Where a share has got to, for the row that started it. */
export type ShareStage =
  | { readonly kind: 'downloading'; readonly progress: number }
  /** Downloaded, and waiting for another file's share sheet to close. */
  | { readonly kind: 'waiting' }
  /** Its share sheet is open. */
  | { readonly kind: 'sharing' };

/** The HTTP status in a failed download's message ("response has status 404"), or null without one. */
export function statusFromDownloadError(error: unknown): number | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const match = /status:?\s*(\d{3})\b/.exec(message);
  return match === null ? null : Number(match[1]);
}

export interface ShareOptions {
  readonly onStage?: (stage: ShareStage) => void;
  readonly signal?: AbortSignal;
}

/** Read through a call, so a check before an `await` doesn't narrow the one after it. */
const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

const ABORTED: ShareResult = { ok: false, reason: 'download', error: { kind: 'aborted' } };

/** The download folders of shares under way, with how many: the sweep leaves them alone. */
const inUse = new Map<string, number>();

/** The share sheets' queue: each turn starts once the one before has finished. */
let lastTurn: Promise<void> = Promise.resolve();
/** Shares holding or waiting for a turn. */
let turnsTaken = 0;

/** A turn at the share sheet: `ready` once the sheets before have closed; `done` passes it on. */
function takeTurn(): { readonly ready: Promise<void>; readonly waiting: boolean; readonly done: () => void } {
  const waiting = turnsTaken > 0;
  turnsTaken += 1;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const ready = lastTurn;
  lastTurn = lastTurn.then(() => finished);
  let over = false;
  const done = () => {
    if (over) return;
    over = true;
    turnsTaken -= 1;
    finish();
  };
  return { ready, waiting, done };
}

/**
 * Settles with the sheet. On Android it also resolves once the app is back in the foreground after
 * the sheet took it away, in case the sheet never reports closing.
 */
function sheetClosed(showing: Promise<void>): Promise<void> {
  if (Platform.OS !== 'android') return showing;
  return new Promise<void>((resolve, reject) => {
    let away = false;
    let over = false;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') away = true;
      else if (away) end(resolve);
    });
    const end = (settle: () => void) => {
      if (over) return;
      over = true;
      subscription.remove();
      settle();
    };
    showing.then(
      () => end(resolve),
      (error: unknown) => end(() => reject(error)),
    );
  });
}

/**
 * Downloads the file (unless it's already here whole) and opens the share sheet for it once any
 * other file's sheet has closed. Never rejects: every failure is a ShareResult.
 */
export async function shareAttachment(api: ApiClient, attachment: Attachment, options: ShareOptions = {}): Promise<ShareResult> {
  const directory = downloadFolder(attachment.id);
  const folder = directory.name;
  inUse.set(folder, (inUse.get(folder) ?? 0) + 1);
  let result: ShareResult = { ok: false, reason: 'share' };
  try {
    result = await shareNow(api, attachment, directory, options);
  } catch {
    // Stays a share that didn't open.
  } finally {
    const left = (inUse.get(folder) ?? 1) - 1;
    if (left > 0) inUse.set(folder, left);
    else {
      inUse.delete(folder);
      // iOS is done with the file once its sheet has closed; a file never handed over goes anywhere.
      if (Platform.OS === 'ios' || !result.ok) deleteQuietly(directory);
    }
  }
  return result;
}

async function shareNow(api: ApiClient, attachment: Attachment, directory: Directory, options: ShareOptions): Promise<ShareResult> {
  const { signal, onStage } = options;
  if (isAborted(signal)) return ABORTED;
  const request = downloadRequest(api, attachment.urls.full);
  if (request === null) return { ok: false, reason: 'unsafe' };
  sweepDownloads(Date.now(), [...inUse.keys()]);
  const target = new File(directory, uploadFileName(attachment.name, 'file'));

  if (!(target.exists && target.size === attachment.size)) {
    try {
      directory.create({ intermediates: true, idempotent: true });
      await File.downloadFileAsync(request.uri, target, {
        headers: { ...request.headers },
        idempotent: true,
        signal,
        onProgress: ({ bytesWritten, totalBytes }) => {
          const total = totalBytes > 0 ? totalBytes : attachment.size;
          if (total > 0) onStage?.({ kind: 'downloading', progress: Math.min(1, bytesWritten / total) });
        },
      });
    } catch (error) {
      if (isAborted(signal)) return ABORTED;
      const status = statusFromDownloadError(error);
      if (status === null) return { ok: false, reason: 'download', error: { kind: 'network' } };
      // Read like any other answer, so a rejected token ends the session here too.
      const answer = api.readResponse({ status, headers: { get: () => null }, text: '' });
      return answer.ok ? { ok: false, reason: 'download', error: { kind: 'invalid-response', status } } : { ok: false, reason: 'download', error: answer.error };
    }
  }

  if (!(await Sharing.isAvailableAsync())) return { ok: false, reason: 'unavailable' };
  const turn = takeTurn();
  try {
    if (turn.waiting) onStage?.({ kind: 'waiting' });
    await turn.ready;
    if (isAborted(signal)) return ABORTED;
    onStage?.({ kind: 'sharing' });
    // On iOS the file's own extension says what it is; a MIME type would add a second extension.
    await sheetClosed(Sharing.shareAsync(target.uri, { dialogTitle: attachment.name, ...(Platform.OS === 'android' ? { mimeType: attachment.contentType } : {}) }));
    return { ok: true };
  } catch {
    return { ok: false, reason: 'share' };
  } finally {
    turn.done();
  }
}
