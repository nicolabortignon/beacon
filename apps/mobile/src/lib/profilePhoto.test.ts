import type { Attachment, User } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiError, type ApiFetch, type ApiResult } from './api';
import type { LocalFile } from './attachments/state';
import type { PickedFile } from './attachments/useComposerAttachments';
import type { UploadTransport } from './mediaApi';
import {
  PHOTO_MAY_NOT_HAVE_CHANGED,
  PHOTO_NOT_CHANGED,
  PHOTO_NOT_REMOVED,
  changePhoto,
  photoDeps,
  photoProgressLabel,
  photoRefusal,
  removePhoto,
  settlePhoto,
  type PhotoDeps,
  type PhotoEffects,
  type PhotoProgress,
} from './profilePhoto';

const MEDIA = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';
const photo = { thumb: `/api/v1/media/${MEDIA}/thumb`, large: `/api/v1/media/${MEDIA}/large` };
const ada: User = {
  id: 'u-ada',
  email: 'ada@example.com',
  displayName: 'Ada Lovelace',
  jobTitle: null,
  department: null,
  location: null,
  pronouns: null,
  bio: null,
  timeZone: null,
  orgRole: 'member',
  status: 'active',
  createdAt: '2026-12-30T10:00:00Z',
  photo: null,
};

const file = (overrides: Partial<LocalFile> = {}): LocalFile => ({
  uri: 'file:///cache/ImagePicker/1.jpg',
  name: 'IMG_0001.jpg',
  mimeType: 'image/jpeg',
  kind: 'image',
  size: 2_000_000,
  width: 1200,
  height: 1200,
  ...overrides,
});
const picked = (overrides: Partial<LocalFile> = {}, convert = false): PickedFile => ({ file: file(overrides), convert });
const staged = file({ uri: 'file:///cache/beacon-uploads/photo-1/IMG_0001.jpg' });
const upload = { id: 'up-1' } as Attachment;

const http = (status: number, fields: Partial<Extract<ApiError, { kind: 'http' }>> = {}): ApiError => ({
  kind: 'http',
  status,
  code: null,
  title: null,
  detail: null,
  fieldErrors: [],
  retryAfterSeconds: null,
  ...fields,
});
const failure = <T>(error: ApiError): ApiResult<T> => ({ ok: false, error });

/** A device and server that do what's asked, each step a spy a test can change. */
function deps(overrides: Partial<PhotoDeps> = {}) {
  const spies = {
    pick: vi.fn<PhotoDeps['pick']>(async () => picked()),
    prepare: vi.fn<PhotoDeps['prepare']>(async () => staged),
    upload: vi.fn<PhotoDeps['upload']>(async (_file, onProgress) => {
      onProgress(0.5);
      onProgress(1);
      return { ok: true, data: upload };
    }),
    setPhoto: vi.fn<PhotoDeps['setPhoto']>(async () => ({ ok: true, data: { ...ada, photo } })),
    deleteUpload: vi.fn<PhotoDeps['deleteUpload']>(async () => undefined),
    discard: vi.fn<PhotoDeps['discard']>(),
    ...overrides,
  };
  return spies;
}

async function run(device: PhotoDeps) {
  const progress: PhotoProgress[] = [];
  const outcome = await changePhoto(device, { key: 'photo-1', onProgress: (step) => progress.push(step) });
  return { outcome, progress };
}

describe('photoRefusal', () => {
  it('refuses photos over 20 MB, and under 128 pixels on a side in the server’s words, before they’re sent', () => {
    expect(photoRefusal(file({ size: 20 * 1024 * 1024 + 1 }))).toBe('This photo is larger than 20 MB. Choose a smaller one.');
    expect(photoRefusal(file({ width: 127, height: 900 }))).toBe('Choose a photo at least 128 pixels wide and tall.');
    expect(photoRefusal(file({ width: 900, height: 100 }))).toBe('Choose a photo at least 128 pixels wide and tall.');
  });

  it('lets through what it can’t measure, and photos within the limits: the server checks again', () => {
    expect(photoRefusal(file())).toBeNull();
    expect(photoRefusal(file({ size: 20 * 1024 * 1024, width: 128, height: 128 }))).toBeNull();
    expect(photoRefusal(file({ size: null, width: null, height: null }))).toBeNull();
  });
});

describe('changePhoto', () => {
  it('uploads the photo picked, makes it the person’s photo and tidies the copy away', async () => {
    const device = deps();
    const { outcome, progress } = await run(device);
    expect(outcome).toEqual({ kind: 'updated', user: { ...ada, photo } });
    expect(device.prepare).toHaveBeenCalledWith(picked(), 'photo-1');
    expect(device.upload).toHaveBeenCalledWith(staged, expect.any(Function));
    expect(device.setPhoto).toHaveBeenCalledWith('up-1');
    expect(device.discard).toHaveBeenCalledWith(staged);
    expect(device.deleteUpload).not.toHaveBeenCalled();
    expect(progress).toEqual([
      { phase: 'preparing' },
      { phase: 'uploading', fraction: 0 },
      { phase: 'uploading', fraction: 0.5 },
      { phase: 'uploading', fraction: 1 },
      { phase: 'saving' },
    ]);
  });

  it('does nothing when the person closes the picker', async () => {
    const device = deps({ pick: vi.fn(async () => null) });
    expect(await run(device)).toEqual({ outcome: { kind: 'cancelled' }, progress: [] });
    expect(device.prepare).not.toHaveBeenCalled();
    expect(device.upload).not.toHaveBeenCalled();
  });

  it('says so when the photo library can’t be opened', async () => {
    const { outcome } = await run(deps({ pick: vi.fn(async () => Promise.reject(new Error('no access'))) }));
    expect(outcome).toEqual({ kind: 'failed', alert: { title: PHOTO_NOT_CHANGED, detail: 'Your photo library couldn’t be opened. Try again.' } });
  });

  it('refuses a big photo before preparing it, and deletes the picker’s copy', async () => {
    const big = picked({ size: 30_000_000 });
    const device = deps({ pick: vi.fn(async () => big) });
    const { outcome } = await run(device);
    expect(outcome).toEqual({ kind: 'failed', alert: { title: PHOTO_NOT_CHANGED, detail: 'This photo is larger than 20 MB. Choose a smaller one.' } });
    expect(device.prepare).not.toHaveBeenCalled();
    expect(device.discard).toHaveBeenCalledWith(big.file);
  });

  it('refuses a photo found too big once it’s copied (the picker didn’t say), without sending it', async () => {
    const device = deps({ pick: vi.fn(async () => picked({ size: null })), prepare: vi.fn(async () => ({ ...staged, size: 25_000_000 })) });
    const { outcome } = await run(device);
    expect(outcome).toMatchObject({ kind: 'failed', alert: { detail: 'This photo is larger than 20 MB. Choose a smaller one.' } });
    expect(device.upload).not.toHaveBeenCalled();
    expect(device.discard).toHaveBeenCalledWith({ ...staged, size: 25_000_000 });
  });

  it('says a photo that can’t be converted or read, and tries to delete the picker’s copy', async () => {
    const heic = picked({ mimeType: 'image/heic' }, true);
    const device = deps({ pick: vi.fn(async () => heic), prepare: vi.fn(async () => Promise.reject(new Error('decode'))) });
    expect((await run(device)).outcome).toMatchObject({ alert: { detail: 'This photo couldn’t be converted to JPEG. Try another one.' } });
    expect(device.discard).toHaveBeenCalledWith(heic.file);
    const unreadable = deps({ prepare: vi.fn(async () => Promise.reject(new Error('io'))) });
    expect((await run(unreadable)).outcome).toMatchObject({ alert: { detail: 'This photo couldn’t be read. Try another one.' } });
  });

  it('says why the upload failed, in the server’s words when it gives them', async () => {
    const unreadable = http(422, { code: 'validation_failed', fieldErrors: [{ field: 'file', message: 'This image couldn’t be read. Try another file.' }] });
    const device = deps({ upload: vi.fn(async () => failure<Attachment>(unreadable)) });
    expect((await run(device)).outcome).toEqual({ kind: 'failed', alert: { title: PHOTO_NOT_CHANGED, detail: 'This image couldn’t be read. Try another file.' } });
    expect(device.setPhoto).not.toHaveBeenCalled();
    expect(device.discard).toHaveBeenCalledWith(staged);

    const tooLarge = deps({ upload: vi.fn(async () => failure<Attachment>(http(413, { code: 'upload_too_large' }))) });
    expect((await run(tooLarge)).outcome).toMatchObject({ alert: { detail: 'This file is too large to upload. Choose a smaller one.' } });
    const offline = deps({ upload: vi.fn(async () => failure<Attachment>({ kind: 'network' })) });
    expect((await run(offline)).outcome).toMatchObject({ alert: { detail: 'Couldn’t upload. Check your connection, then try again.' } });
  });

  it('says why the server didn’t take the photo, in its words, and deletes the upload', async () => {
    const tiny = http(422, { code: 'validation_failed', fieldErrors: [{ field: 'uploadId', message: 'Choose a photo at least 128 pixels wide and tall.' }] });
    const device = deps({ setPhoto: vi.fn(async () => failure<User>(tiny)) });
    expect((await run(device)).outcome).toEqual({ kind: 'failed', alert: { title: PHOTO_NOT_CHANGED, detail: 'Choose a photo at least 128 pixels wide and tall.' } });
    expect(device.deleteUpload).toHaveBeenCalledWith('up-1');
    expect(device.discard).toHaveBeenCalledWith(staged);
  });

  it('says when to try again after too many new photos, or while the server is busy with images', async () => {
    const limited = deps({ setPhoto: vi.fn(async () => failure<User>(http(429, { code: 'rate_limited', retryAfterSeconds: 2400 }))) });
    expect((await run(limited)).outcome).toMatchObject({ kind: 'failed', alert: { title: PHOTO_NOT_CHANGED, detail: 'Too many new photos for now. Try again in 40 minutes.' } });
    expect(limited.deleteUpload).toHaveBeenCalledWith('up-1');

    const detail = 'The server is busy with other images. Try again in 30 seconds.';
    const busy = deps({ setPhoto: vi.fn(async () => failure<User>(http(503, { code: 'busy', detail, retryAfterSeconds: 30 }))) });
    expect((await run(busy)).outcome).toMatchObject({ alert: { detail } });
    const quietBusy = deps({ setPhoto: vi.fn(async () => failure<User>(http(503, { code: 'busy', retryAfterSeconds: 30 }))) });
    expect((await run(quietBusy)).outcome).toMatchObject({ alert: { detail: 'The server is busy processing other images. Try again in 30 seconds.' } });
  });

  it('leaves the upload when the answer doesn’t say whether it became the photo, and says it may not have', async () => {
    // A proxy that stopped waiting for the media worker, which can take two minutes.
    const gatewayTimeout = deps({ setPhoto: vi.fn(async () => failure<User>(http(504))) });
    expect((await run(gatewayTimeout)).outcome).toEqual({
      kind: 'unconfirmed',
      alert: { title: PHOTO_MAY_NOT_HAVE_CHANGED, detail: "The server isn't available right now. Try again in a few minutes." },
    });
    expect(gatewayTimeout.deleteUpload).not.toHaveBeenCalled();
    expect(gatewayTimeout.discard).toHaveBeenCalledWith(staged);

    const offline = deps({ setPhoto: vi.fn(async () => failure<User>({ kind: 'network' })) });
    expect((await run(offline)).outcome).toEqual({
      kind: 'unconfirmed',
      alert: { title: PHOTO_MAY_NOT_HAVE_CHANGED, detail: "Can't reach the server. Check your connection, then try again." },
    });
    expect(offline.deleteUpload).not.toHaveBeenCalled();
    const slow = deps({ setPhoto: vi.fn(async () => failure<User>({ kind: 'timeout' })) });
    expect((await run(slow)).outcome).toMatchObject({ kind: 'unconfirmed' });
    expect(slow.deleteUpload).not.toHaveBeenCalled();
  });

  it('says nothing once the session has ended: the app is already back at sign-in', async () => {
    const signedOut = http(401, { code: 'unauthorized' });
    const onSet = deps({ setPhoto: vi.fn(async () => failure<User>(signedOut)) });
    expect((await run(onSet)).outcome).toEqual({ kind: 'signed-out' });
    expect(onSet.deleteUpload).not.toHaveBeenCalled();
    expect(onSet.discard).toHaveBeenCalledWith(staged);
    const onUpload = deps({ upload: vi.fn(async () => failure<Attachment>(signedOut)) });
    expect((await run(onUpload)).outcome).toEqual({ kind: 'signed-out' });
  });
});

describe('removePhoto', () => {
  it('answers with the person without a photo', async () => {
    expect(await removePhoto(async () => ({ ok: true, data: ada }))).toEqual({ kind: 'removed', user: ada });
  });

  it('says why it wasn’t removed, or nothing once the session has ended', async () => {
    expect(await removePhoto(async () => failure<User>({ kind: 'network' }))).toEqual({
      kind: 'failed',
      alert: { title: PHOTO_NOT_REMOVED, detail: "Can't reach the server. Check your connection, then try again." },
    });
    expect(await removePhoto(async () => failure<User>(http(401, { code: 'unauthorized' })))).toEqual({ kind: 'signed-out' });
  });
});

describe('settlePhoto', () => {
  function effects() {
    return {
      updateUser: vi.fn<PhotoEffects['updateUser']>(),
      refresh: vi.fn<PhotoEffects['refresh']>(),
      showToast: vi.fn<PhotoEffects['showToast']>(),
      showAlert: vi.fn<PhotoEffects['showAlert']>(),
      focusChoose: vi.fn<PhotoEffects['focusChoose']>(),
    };
  }

  it('records the person and says so when the photo changed or went', () => {
    const updated = effects();
    settlePhoto({ kind: 'updated', user: { ...ada, photo } }, updated);
    expect(updated.updateUser).toHaveBeenCalledWith({ ...ada, photo });
    expect(updated.showToast).toHaveBeenCalledWith('positive', 'Photo updated.');
    const removed = effects();
    settlePhoto({ kind: 'removed', user: ada }, removed);
    expect(removed.updateUser).toHaveBeenCalledWith(ada);
    expect(removed.showToast).toHaveBeenCalledWith('positive', 'Photo removed.');
    expect(removed.refresh).not.toHaveBeenCalled();
  });

  it('moves the screen reader to Choose photo once Remove photo has gone with the photo', () => {
    const removed = effects();
    settlePhoto({ kind: 'removed', user: ada }, removed);
    expect(removed.focusChoose).toHaveBeenCalledOnce();
    // A new photo keeps Remove photo, and focus stays where it is.
    const updated = effects();
    settlePhoto({ kind: 'updated', user: { ...ada, photo } }, updated);
    expect(updated.focusChoose).not.toHaveBeenCalled();
  });

  it('shows a refusal, and asks for the person again only when it’s unclear what happened', () => {
    const alert = { title: PHOTO_NOT_CHANGED, detail: 'Choose a photo at least 128 pixels wide and tall.' };
    const refused = effects();
    settlePhoto({ kind: 'failed', alert }, refused);
    expect(refused.showAlert).toHaveBeenCalledWith(alert);
    expect(refused.refresh).not.toHaveBeenCalled();

    const unclear = { title: PHOTO_MAY_NOT_HAVE_CHANGED, detail: "Can't reach the server. Check your connection, then try again." };
    const unconfirmed = effects();
    settlePhoto({ kind: 'unconfirmed', alert: unclear }, unconfirmed);
    expect(unconfirmed.refresh).toHaveBeenCalledOnce();
    expect(unconfirmed.showAlert).toHaveBeenCalledWith(unclear);
    expect(unconfirmed.updateUser).not.toHaveBeenCalled();
  });

  it('does nothing when the picker was closed or the session ended', () => {
    for (const outcome of [{ kind: 'cancelled' }, { kind: 'signed-out' }] as const) {
      const quiet = effects();
      settlePhoto(outcome, quiet);
      expect([quiet.updateUser, quiet.refresh, quiet.showToast, quiet.showAlert, quiet.focusChoose].every((spy) => spy.mock.calls.length === 0)).toBe(true);
    }
  });
});

describe('photoProgressLabel', () => {
  it('names each step for screen readers, with the upload’s percentage', () => {
    expect(photoProgressLabel({ phase: 'preparing' })).toEqual({ label: 'Preparing your photo' });
    expect(photoProgressLabel({ phase: 'uploading', fraction: 0.404 })).toEqual({ label: 'Uploading your photo', value: 40 });
    expect(photoProgressLabel({ phase: 'saving' })).toEqual({ label: 'Saving your photo' });
  });
});

describe('photoDeps', () => {
  it('uploads through the composer’s upload, then sets the photo, with the session’s token', async () => {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ ...ada, photo }) }));
    const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok', fetch });
    const uploaded = { ...upload, kind: 'image', name: 'IMG_0001.jpg', contentType: 'image/jpeg', size: 1, width: 1200, height: 1200, animated: false, placeholder: null, altText: '', urls: { full: `/api/v1/media/${MEDIA}/full`, large: null, thumb: null } };
    const transport = vi.fn<UploadTransport>(async (request) => {
      request.onProgress(1, 2);
      return { status: 201, headers: {}, body: JSON.stringify(uploaded) };
    });
    const device = photoDeps(api, { pick: async () => picked(), prepare: async () => staged, transport, discard: () => undefined });
    const progress: PhotoProgress[] = [];
    expect(await changePhoto(device, { key: 'photo-1', onProgress: (step) => progress.push(step) })).toEqual({ kind: 'updated', user: { ...ada, photo } });
    expect(transport.mock.calls[0]![0]).toMatchObject({
      url: 'https://beacon.example.com/api/v1/uploads',
      fileUri: staged.uri,
      mimeType: 'image/jpeg',
      headers: { Authorization: 'Bearer tok' },
    });
    expect(progress).toContainEqual({ phase: 'uploading', fraction: 0.5 });
    const [url, init] = fetch.mock.calls[0]!;
    expect([url, init.method, JSON.parse(init.body!)]).toEqual(['https://beacon.example.com/api/v1/users/me/photo', 'PUT', { uploadId: 'up-1' }]);
  });
});
