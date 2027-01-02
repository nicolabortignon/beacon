import type { Attachment } from '@beacon/core';
import { MEDIA_LIMITS } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import type { ApiError } from '../api';
import {
  attachmentInputs,
  attachmentsChanged,
  attachmentsReducer,
  attachmentsStatus,
  cleanAltText,
  focusAfterRemoval,
  limitNotice,
  slotsFor,
  summarise,
  uploadFailure,
  uploadsToStart,
  type AttachmentsState,
  type LocalFile,
} from './state';

const file = (name: string, kind: 'image' | 'file' = 'image'): LocalFile => ({
  uri: `file:///cache/${name}`,
  name,
  mimeType: kind === 'image' ? 'image/jpeg' : 'application/pdf',
  kind,
  size: 1000,
  width: kind === 'image' ? 800 : null,
  height: kind === 'image' ? 600 : null,
});

const attachment = (id: string, overrides: Partial<Attachment> = {}): Attachment => ({
  id,
  kind: 'image',
  name: `${id}.jpg`,
  contentType: 'image/jpeg',
  size: 1000,
  width: 800,
  height: 600,
  animated: false,
  placeholder: null,
  altText: '',
  urls: { full: `/api/v1/media/${id}/full`, large: `/api/v1/media/${id}/large`, thumb: `/api/v1/media/${id}/thumb` },
  ...overrides,
});

const httpError = (status: number, extra: Partial<Extract<ApiError, { kind: 'http' }>> = {}): ApiError => ({
  kind: 'http',
  status,
  code: null,
  title: null,
  detail: null,
  fieldErrors: [],
  retryAfterSeconds: null,
  ...extra,
});

function apply(state: AttachmentsState, ...actions: Parameters<typeof attachmentsReducer>[1][]): AttachmentsState {
  return actions.reduce(attachmentsReducer, state);
}

const empty: AttachmentsState = { items: [] };

describe('adding and uploading', () => {
  it('queues new files, then tracks each upload’s progress until it’s done', () => {
    let state = apply(empty, { type: 'added', items: [{ key: 'a', file: file('a.jpg'), preparing: false }, { key: 'b', file: file('b.heic'), preparing: true }] });
    expect(state.items.map((item) => [item.key, item.status])).toEqual([
      ['a', 'queued'],
      ['b', 'preparing'],
    ]);

    state = apply(state, { type: 'prepared', key: 'b', file: file('b.jpg') }, { type: 'started', key: 'a' }, { type: 'progress', key: 'a', fraction: 0.4 });
    expect(state.items[0]).toMatchObject({ key: 'a', status: 'uploading', progress: 0.4 });
    expect(state.items[1]).toMatchObject({ key: 'b', status: 'queued', file: { name: 'b.jpg' } });

    state = apply(state, { type: 'uploaded', key: 'a', attachment: attachment('m-a') });
    expect(state.items[0]).toMatchObject({ key: 'a', status: 'done', attachment: { id: 'm-a' }, existing: false });
    expect(summarise(state.items)).toEqual({ total: 2, pending: 1, failed: 0, done: 1, uploading: 0 });
  });

  it('never lets progress go backwards or past the end', () => {
    const state = apply(
      empty,
      { type: 'added', items: [{ key: 'a', file: file('a.jpg'), preparing: false }] },
      { type: 'started', key: 'a' },
      { type: 'progress', key: 'a', fraction: 0.7 },
      { type: 'progress', key: 'a', fraction: 0.2 },
    );
    expect(state.items[0]).toMatchObject({ progress: 0.7 });
    expect(apply(state, { type: 'progress', key: 'a', fraction: 3 }).items[0]).toMatchObject({ progress: 1 });
  });

  it('ignores news about items that were removed meanwhile', () => {
    const state = apply(
      empty,
      { type: 'added', items: [{ key: 'a', file: file('a.jpg'), preparing: false }] },
      { type: 'started', key: 'a' },
      { type: 'removed', key: 'a' },
      { type: 'progress', key: 'a', fraction: 0.5 },
      { type: 'uploaded', key: 'a', attachment: attachment('m-a') },
      { type: 'failed', key: 'a', error: { message: 'x', retryable: true } },
    );
    expect(state.items).toEqual([]);
  });

  it('starts queued uploads in order, two at a time', () => {
    const state = apply(
      empty,
      {
        type: 'added',
        items: ['a', 'b', 'c', 'd'].map((key) => ({ key, file: file(`${key}.jpg`), preparing: false })),
      },
      { type: 'started', key: 'a' },
    );
    expect(uploadsToStart(state.items)).toEqual(['b']);
    expect(uploadsToStart(apply(state, { type: 'uploaded', key: 'a', attachment: attachment('m-a') }).items)).toEqual(['b', 'c']);
  });
});

describe('errors and retrying', () => {
  it('keeps a failed item with its message until it’s retried or removed', () => {
    let state = apply(
      empty,
      { type: 'added', items: [{ key: 'a', file: file('a.jpg'), preparing: false }] },
      { type: 'started', key: 'a' },
      { type: 'failed', key: 'a', error: { message: 'Couldn’t upload. Check your connection, then try again.', retryable: true } },
    );
    expect(state.items[0]).toMatchObject({ status: 'failed', error: { retryable: true } });
    expect(summarise(state.items)).toMatchObject({ failed: 1, pending: 0 });

    state = apply(state, { type: 'retry', key: 'a' });
    expect(state.items[0]).toMatchObject({ status: 'queued' });
    expect(uploadsToStart(state.items)).toEqual(['a']);
  });

  it('explains each refusal, and only offers Retry when trying again could work', () => {
    expect(uploadFailure(httpError(413))).toEqual({ message: 'This file is too large to upload. Choose a smaller one.', retryable: false });
    expect(uploadFailure(httpError(507))).toEqual({ message: 'The server is out of storage space. Try again later.', retryable: true });
    const unreadable = httpError(422, { code: 'validation_failed', fieldErrors: [{ field: 'file', message: 'This image couldn’t be read. Try another file.' }] });
    expect(uploadFailure(unreadable)).toEqual({ message: 'This image couldn’t be read. Try another file.', retryable: false });
    expect(uploadFailure(httpError(429, { code: 'rate_limited', retryAfterSeconds: 30 }))).toEqual({
      message: 'Too many uploads at once. Try again in 30 seconds.',
      retryable: true,
    });
    expect(uploadFailure({ kind: 'network' })).toEqual({ message: 'Couldn’t upload. Check your connection, then try again.', retryable: true });
    expect(uploadFailure({ kind: 'timeout' })).toEqual({ message: 'Couldn’t upload. Check your connection, then try again.', retryable: true });
    expect(uploadFailure(httpError(500))).toEqual({ message: "The server isn't available right now. Try again in a few minutes.", retryable: true });
    expect(uploadFailure(httpError(403, { code: 'forbidden' }))).toEqual({ message: "You don't have permission to do that. Ask an administrator if you need access.", retryable: false });
  });

  it('says in the server’s words why it won’t take more at once, or is busy with images', () => {
    const files = "You're uploading a lot of files at once. Wait for some to finish, then try again.";
    expect(uploadFailure(httpError(429, { code: 'rate_limited', detail: files, retryAfterSeconds: 10 }))).toEqual({ message: files, retryable: true });
    const busy = 'The server is busy processing other images. Try again in 30 seconds.';
    expect(uploadFailure(httpError(503, { code: 'busy', detail: busy, retryAfterSeconds: 30 }))).toEqual({ message: busy, retryable: true });
    // Without the server's words, the app says the same in its own.
    expect(uploadFailure(httpError(503, { code: 'busy', retryAfterSeconds: 30 }))).toEqual({
      message: 'The server is busy processing other images. Try again in 30 seconds.',
      retryable: true,
    });
  });
});

describe('the limit', () => {
  it('takes only as many new files as there’s room for, and says how many were left out', () => {
    const nine = apply(empty, {
      type: 'added',
      items: Array.from({ length: 9 }, (_, index) => ({ key: `k${index}`, file: file(`${index}.jpg`), preparing: false })),
    });
    expect(slotsFor(nine.items, 3)).toEqual({ accepted: 1, dropped: 2 });
    expect(slotsFor([], 12)).toEqual({ accepted: MEDIA_LIMITS.maxAttachments, dropped: 2 });
    expect(limitNotice(2)).toBe('You can attach up to 10 photos and files to a post. 2 weren’t added.');
    expect(limitNotice(1)).toBe('You can attach up to 10 photos and files to a post. 1 wasn’t added.');
    // A chat message takes as many.
    expect(limitNotice(3, 'message')).toBe('You can attach up to 10 photos and files to a message. 3 weren’t added.');
  });

  it('refuses to hold more than the limit, whatever it’s asked to add', () => {
    const state = apply(empty, {
      type: 'added',
      items: Array.from({ length: 12 }, (_, index) => ({ key: `k${index}`, file: file(`${index}.jpg`), preparing: false })),
    });
    expect(state.items).toHaveLength(MEDIA_LIMITS.maxAttachments);
  });
});

describe('focus after removing one', () => {
  const queued = (key: string) => ({ key, altText: '', status: 'queued' as const, file: file(`${key}.jpg`) });

  it('goes to the one now in its place, or the one before when it was the last', () => {
    // [a, b, c] with b removed (index 1), then with c removed (index 2).
    expect(focusAfterRemoval([queued('a'), queued('c')], 1)).toBe('c');
    expect(focusAfterRemoval([queued('a'), queued('b')], 2)).toBe('b');
    expect(focusAfterRemoval([queued('b'), queued('c')], 0)).toBe('b');
  });

  it('has nowhere in the tray to go once it’s empty', () => {
    expect(focusAfterRemoval([], 0)).toBeNull();
  });
});

describe('the status line', () => {
  it('says what’s still uploading, what failed, or how many are attached', () => {
    expect(attachmentsStatus({ total: 5, pending: 2, uploading: 2, failed: 0, done: 3 })).toBe('2 of 5 still uploading…');
    expect(attachmentsStatus({ total: 5, pending: 1, uploading: 1, failed: 1, done: 3 })).toBe('1 attachment wasn’t uploaded. Retry or remove it to post.');
    expect(attachmentsStatus({ total: 5, pending: 0, uploading: 0, failed: 2, done: 3 })).toBe('2 attachments weren’t uploaded. Retry or remove them to post.');
    expect(attachmentsStatus({ total: 3, pending: 0, uploading: 0, failed: 0, done: 3 })).toBe('3 of 10 attachments');
  });

  it('says "send" for a chat message', () => {
    expect(attachmentsStatus({ total: 2, pending: 0, uploading: 0, failed: 1, done: 1 }, 'message')).toBe('1 attachment wasn’t uploaded. Retry or remove it to send.');
    expect(attachmentsStatus({ total: 2, pending: 0, uploading: 0, failed: 2, done: 0 }, 'message')).toBe('2 attachments weren’t uploaded. Retry or remove them to send.');
    expect(attachmentsStatus({ total: 2, pending: 1, uploading: 1, failed: 0, done: 1 }, 'message')).toBe('1 of 2 still uploading…');
  });
});

describe('clearing', () => {
  it('starts again with nothing, once what was there has been sent', () => {
    const state = apply(empty, { type: 'added', items: [{ key: 'k1', file: file('a.jpg'), preparing: false }] });
    expect(apply(state, { type: 'cleared' })).toEqual(empty);
    expect(apply(empty, { type: 'cleared' })).toBe(empty);
  });
});

describe('descriptions', () => {
  it('keeps alt text to one line of at most 1,000 characters', () => {
    expect(cleanAltText('A chart\nshowing\tgrowth')).toBe('A chart showing growth');
    expect(Array.from(cleanAltText('é'.repeat(1_200)))).toHaveLength(MEDIA_LIMITS.altTextMaxLength);
    const state = apply(
      empty,
      { type: 'added', items: [{ key: 'a', file: file('a.jpg'), preparing: false }] },
      { type: 'alt-text', key: 'a', text: 'Team\nphoto' },
    );
    expect(state.items[0]).toMatchObject({ altText: 'Team photo' });
  });
});

describe('what the post sends', () => {
  it('lists finished uploads in order, with trimmed descriptions for images only', () => {
    const state = apply(
      empty,
      {
        type: 'added',
        items: [
          { key: 'a', file: file('a.jpg'), preparing: false },
          { key: 'b', file: file('b.pdf', 'file'), preparing: false },
          { key: 'c', file: file('c.jpg'), preparing: false },
        ],
      },
      { type: 'uploaded', key: 'a', attachment: attachment('m-a') },
      { type: 'uploaded', key: 'b', attachment: attachment('m-b', { kind: 'file', contentType: 'application/pdf' }) },
      { type: 'alt-text', key: 'a', text: '  The team at the offsite  ' },
      { type: 'alt-text', key: 'b', text: 'ignored for files' },
    );
    expect(attachmentInputs(state.items)).toEqual([{ id: 'm-a', altText: 'The team at the offsite' }, { id: 'm-b' }]);
  });
});

describe('edit mode', () => {
  const existing = [attachment('m-1', { altText: 'Whiteboard' }), attachment('m-2', { kind: 'file', contentType: 'application/pdf', name: 'Notes.pdf' })];

  it('shows the post’s attachments as they are, with their descriptions', () => {
    const state = apply(empty, { type: 'loaded', attachments: existing });
    expect(state.items.map((item) => [item.status, item.status === 'done' && item.existing, item.altText])).toEqual([
      ['done', true, 'Whiteboard'],
      ['done', true, ''],
    ]);
    expect(attachmentInputs(state.items)).toEqual([{ id: 'm-1', altText: 'Whiteboard' }, { id: 'm-2' }]);
    expect(attachmentsChanged(existing, state.items)).toBe(false);
  });

  it('notices removals, additions, reordering and changed descriptions', () => {
    const loaded = apply(empty, { type: 'loaded', attachments: existing });
    const firstKey = loaded.items[0]!.key;
    expect(attachmentsChanged(existing, apply(loaded, { type: 'removed', key: firstKey }).items)).toBe(true);
    expect(attachmentsChanged(existing, apply(loaded, { type: 'alt-text', key: firstKey, text: 'Whiteboard, day two' }).items)).toBe(true);
    expect(attachmentsChanged(existing, apply(loaded, { type: 'alt-text', key: firstKey, text: ' Whiteboard ' }).items)).toBe(false);
    const added = apply(loaded, { type: 'added', items: [{ key: 'n', file: file('n.jpg'), preparing: false }] }, { type: 'uploaded', key: 'n', attachment: attachment('m-3') });
    expect(attachmentsChanged(existing, added.items)).toBe(true);
    expect(attachmentsChanged([...existing].reverse(), loaded.items)).toBe(true);
  });
});
