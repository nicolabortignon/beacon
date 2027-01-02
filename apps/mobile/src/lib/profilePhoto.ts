// The person's own profile photo (Canopus), without React: choosing one is picking it from the
// library (cropped square in the system's editor), checking it, copying it under its name, uploading
// it as the composer uploads attachments (`POST /uploads`, with progress), then making that upload
// the photo (`PUT /users/me/photo`); removing it is `DELETE /users/me/photo`. Both answer with the
// person as they are now. Refusals come back in the server's words. The device and the server are
// injected (photoDeps wires the real ones), so it's unit-tested in Node.

import type { Attachment, User } from '@beacon/core';
import { setMyPhoto } from './accountsApi';
import { endsSession, type ApiClient, type ApiError, type ApiResult } from './api';
import { uploadFailure, type LocalFile } from './attachments/state';
import type { PickedFile } from './attachments/useComposerAttachments';
import { deleteUpload, uploadAttachment, type UploadTransport } from './mediaApi';
import { apiErrorMessage, retryAfterText, type ErrorMessage } from './messages';

/** Photos larger than this aren't sent: 20 MiB, the plan's limit for a photo (a phone's are 2 to 12 MB). */
export const PHOTO_MAX_BYTES = 20 * 1024 * 1024;
/** The server wants at least this many pixels on each side. */
export const PHOTO_MIN_SIDE = 128;

/** The inline alert's title when a new photo didn't take, and when removing it failed. */
export const PHOTO_NOT_CHANGED = 'Your photo wasn’t changed';
export const PHOTO_NOT_REMOVED = 'Your photo wasn’t removed';
/** Its title when the server's answer (or its absence) doesn't say whether the new photo took. */
export const PHOTO_MAY_NOT_HAVE_CHANGED = 'Your photo may not have changed';

const TOO_LARGE = 'This photo is larger than 20 MB. Choose a smaller one.';
/** The server's own words for it, said before the photo is sent. */
const TOO_SMALL = 'Choose a photo at least 128 pixels wide and tall.';
const PICK_FAILED = 'Your photo library couldn’t be opened. Try again.';
const CONVERT_FAILED = 'This photo couldn’t be converted to JPEG. Try another one.';
const READ_FAILED = 'This photo couldn’t be read. Try another one.';

/**
 * Why a photo can't be sent, before it is: over 20 MB, or under 128 pixels on a side (in the
 * server's words). Null when it can, and for what the picker couldn't measure: the server checks
 * everything again.
 */
export function photoRefusal(file: Pick<LocalFile, 'size' | 'width' | 'height'>): string | null {
  if (file.size !== null && file.size > PHOTO_MAX_BYTES) return TOO_LARGE;
  if (file.width !== null && file.height !== null && Math.min(file.width, file.height) < PHOTO_MIN_SIDE) return TOO_SMALL;
  return null;
}

/** Where a new photo is: copied under its name (and made a JPEG if it must be), uploading, then being made the photo. */
export type PhotoProgress = { readonly phase: 'preparing' } | { readonly phase: 'uploading'; readonly fraction: number } | { readonly phase: 'saving' };

/** What the progress circle says and shows: the step for screen readers, and the upload's percentage. */
export function photoProgressLabel(progress: PhotoProgress): { readonly label: string; readonly value?: number } {
  switch (progress.phase) {
    case 'preparing':
      return { label: 'Preparing your photo' };
    case 'uploading':
      return { label: 'Uploading your photo', value: Math.round(progress.fraction * 100) };
    case 'saving':
      return { label: 'Saving your photo' };
  }
}

export type PhotoOutcome =
  /** The person closed the picker: nothing changed, nothing to say. */
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'updated'; readonly user: User }
  | { readonly kind: 'removed'; readonly user: User }
  | { readonly kind: 'failed'; readonly alert: ErrorMessage }
  /**
   * No answer, or a server error, while the upload was being made the photo: it may have become the
   * photo all the same. The person is asked for again, so the app shows the photo they have.
   */
  | { readonly kind: 'unconfirmed'; readonly alert: ErrorMessage }
  /** The session ended meanwhile: the app is already back at sign-in, with its own notice. */
  | { readonly kind: 'signed-out' };

export interface PhotoDeps {
  /** The library, cropped square; null when the person cancels. */
  readonly pick: () => Promise<PickedFile | null>;
  /** Copies the photo under its name for the upload (a JPEG if it must be). Throws when it can't. */
  readonly prepare: (picked: PickedFile, key: string) => Promise<LocalFile>;
  /** `POST /uploads`, with progress from 0 to 1. */
  readonly upload: (file: LocalFile, onProgress: (fraction: number) => void) => Promise<ApiResult<Attachment>>;
  /** `PUT /users/me/photo`. */
  readonly setPhoto: (uploadId: string) => Promise<ApiResult<User>>;
  /** `DELETE /uploads/{id}`, for an upload that didn't become the photo. Best effort. */
  readonly deleteUpload: (uploadId: string) => Promise<unknown>;
  /** Deletes a copy on the device. Best effort. */
  readonly discard: (file: LocalFile) => void;
}

const failed = (detail: string): PhotoOutcome => ({ kind: 'failed', alert: { title: PHOTO_NOT_CHANGED, detail } });

/** An answer the app always words the same way: "Can't reach the server. Check your connection, …". */
function sentence(error: ApiError): string {
  const { title, detail } = apiErrorMessage(error);
  return `${title}. ${detail}`;
}

/** Why the server didn't make the upload the photo: its words on `uploadId`, its limits, or as usual. */
function setPhotoFailure(error: ApiError): string {
  if (error.kind !== 'http') return sentence(error);
  const onUpload = error.fieldErrors.find((problem) => problem.field === 'uploadId');
  if (onUpload !== undefined) return onUpload.message;
  // 10 new photos an hour, or 10 of the person's images waiting to be processed.
  if (error.status === 429) return `Too many new photos for now. ${retryAfterText(error.retryAfterSeconds)}`;
  if (error.code === 'busy') return error.detail ?? `The server is busy processing other images. ${retryAfterText(error.retryAfterSeconds)}`;
  return sentence(error);
}

/**
 * Whether the server clearly refused to make the upload the photo (4xx: not a photo, too small, too
 * many new photos, not allowed), so it isn't and won't be. No answer, a timeout, an answer that
 * couldn't be read or a server error (a proxy's 502 or 504 while the media worker, which can take
 * two minutes, is still making the photo) leave it unclear.
 */
function refusedPhoto(error: ApiError): boolean {
  return error.kind === 'http' && error.status >= 400 && error.status < 500;
}

/**
 * Picks a photo and makes it the person's, reporting each step. The copies on the device are deleted
 * however it ends, and an upload the server refused as the photo is deleted from the server straight
 * away rather than at its daily clean-up. One that may have become the photo (no clear answer) is
 * left to that clean-up, which deletes only the uploads nothing uses.
 */
export async function changePhoto(deps: PhotoDeps, options: { readonly key: string; readonly onProgress: (progress: PhotoProgress) => void }): Promise<PhotoOutcome> {
  const { key, onProgress } = options;
  let picked: PickedFile | null;
  try {
    picked = await deps.pick();
  } catch {
    return failed(PICK_FAILED);
  }
  if (picked === null) return { kind: 'cancelled' };
  const early = photoRefusal(picked.file);
  if (early !== null) {
    deps.discard(picked.file);
    return failed(early);
  }

  onProgress({ phase: 'preparing' });
  let file: LocalFile;
  try {
    file = await deps.prepare(picked, key);
  } catch {
    deps.discard(picked.file);
    return failed(picked.convert ? CONVERT_FAILED : READ_FAILED);
  }

  try {
    // The copy's size, when the picker didn't say.
    const late = photoRefusal(file);
    if (late !== null) return failed(late);
    onProgress({ phase: 'uploading', fraction: 0 });
    const uploaded = await deps.upload(file, (fraction) => onProgress({ phase: 'uploading', fraction }));
    if (!uploaded.ok) return endsSession(uploaded.error) ? { kind: 'signed-out' } : failed(uploadFailure(uploaded.error).message);
    onProgress({ phase: 'saving' });
    const set = await deps.setPhoto(uploaded.data.id);
    if (set.ok) return { kind: 'updated', user: set.data };
    if (endsSession(set.error)) return { kind: 'signed-out' };
    if (!refusedPhoto(set.error)) return { kind: 'unconfirmed', alert: { title: PHOTO_MAY_NOT_HAVE_CHANGED, detail: setPhotoFailure(set.error) } };
    deps.deleteUpload(uploaded.data.id).catch(() => undefined);
    return failed(setPhotoFailure(set.error));
  } finally {
    deps.discard(file);
  }
}

/** Removes the person's photo (`DELETE /users/me/photo`), after they've confirmed. */
export async function removePhoto(remove: () => Promise<ApiResult<User>>): Promise<PhotoOutcome> {
  const result = await remove();
  if (result.ok) return { kind: 'removed', user: result.data };
  if (endsSession(result.error)) return { kind: 'signed-out' };
  return { kind: 'failed', alert: { title: PHOTO_NOT_REMOVED, detail: sentence(result.error) } };
}

/** What the app does with a photo's outcome (the session, the kit's toasts, Edit profile's alert). */
export interface PhotoEffects {
  /** Records the person as the server has them now, wherever the session's person shows. */
  readonly updateUser: (user: User) => void;
  /** Asks the server for the person again (`GET /auth/session`). */
  readonly refresh: () => void;
  readonly showToast: (variant: 'positive' | 'negative', message: string) => void;
  /** Shows a failure on Edit profile, under the photo's buttons. */
  readonly showAlert: (alert: ErrorMessage) => void;
  /** Moves the screen reader to Choose photo (Remove photo has gone with the photo). */
  readonly focusChoose: () => void;
}

/**
 * Tells the person how it went: a new photo or its removal is recorded and confirmed in a toast (and
 * after a removal, the screen reader moves to Choose photo), and a failure shows in Edit profile's alert. When it's unclear whether the new photo took, the person is
 * asked for again too, so every screen shows the photo they really have.
 */
export function settlePhoto(outcome: PhotoOutcome, effects: PhotoEffects): void {
  switch (outcome.kind) {
    case 'updated':
      effects.updateUser(outcome.user);
      effects.showToast('positive', 'Photo updated.');
      return;
    case 'removed':
      effects.updateUser(outcome.user);
      effects.showToast('positive', 'Photo removed.');
      // The button that had focus has gone: the way to add a photo again takes it, as on the web.
      effects.focusChoose();
      return;
    case 'unconfirmed':
      effects.refresh();
      effects.showAlert(outcome.alert);
      return;
    case 'failed':
      effects.showAlert(outcome.alert);
      return;
    case 'cancelled':
    case 'signed-out':
      return;
  }
}

/** The device's part: the picker, the copy and the upload's transport (attachments/native.ts in the app). */
export interface PhotoDevice {
  readonly pick: PhotoDeps['pick'];
  readonly prepare: PhotoDeps['prepare'];
  readonly transport: UploadTransport;
  readonly discard: PhotoDeps['discard'];
}

/** The photo's steps against the connected server: the composer's upload, then the photo calls. */
export function photoDeps(api: ApiClient, device: PhotoDevice): PhotoDeps {
  return {
    pick: device.pick,
    prepare: device.prepare,
    // Never cancelled: leaving the screen lets the photo finish, and the Me tab shows it.
    upload: (file, onProgress) => uploadAttachment(api, device.transport, { uri: file.uri, mimeType: file.mimeType }, { signal: new AbortController().signal, onProgress }),
    setPhoto: (uploadId) => setMyPhoto(api, uploadId),
    deleteUpload: (uploadId) => deleteUpload(api, uploadId),
    discard: device.discard,
  };
}
