// The composer's attachments: each photo or file from the moment it's picked until the post is
// sent, as the plan's upload rules describe. New files are prepared (HEIC becomes JPEG), wait for
// an upload slot, upload with progress, and end up done or failed; a failed one can be retried or
// removed. Editing a post starts from its attachments, already done. At most 10. Pure, so it can be
// unit-tested in Node; useComposerAttachments.ts runs it.

import { MEDIA_LIMITS, type Attachment, type AttachmentInput, type AttachmentKind } from '@beacon/core';
import type { ApiError } from '../api';
import { apiErrorMessage, retryAfterText } from '../messages';

/** A picked photo or file on the device, as it will be (or was) uploaded. */
export interface LocalFile {
  readonly uri: string;
  /** The name the upload goes under, which the server keeps (cleaned). */
  readonly name: string;
  readonly mimeType: string;
  /** What the person picked it as; the server's answer says what it really is. */
  readonly kind: AttachmentKind;
  readonly size: number | null;
  readonly width: number | null;
  readonly height: number | null;
}

export interface UploadFailure {
  /** What went wrong and what to do, in one or two sentences. */
  readonly message: string;
  /** False when trying the same file again can't work: it's too large or the server can't read it. */
  readonly retryable: boolean;
}

interface ItemBase {
  /** Stable for the item's life, for lists and for matching late news to it. */
  readonly key: string;
  /** The image's description; '' when there is none. Sent only for images. */
  readonly altText: string;
}

export type DraftAttachment =
  /** Being made ready on the device: converted to JPEG, or copied under its name. */
  | (ItemBase & { readonly status: 'preparing'; readonly file: LocalFile })
  /** Waiting for an upload slot. */
  | (ItemBase & { readonly status: 'queued'; readonly file: LocalFile })
  | (ItemBase & { readonly status: 'uploading'; readonly file: LocalFile; readonly progress: number })
  | (ItemBase & { readonly status: 'failed'; readonly file: LocalFile; readonly error: UploadFailure })
  /** Uploaded in this composer (`existing` false), or already on the post being edited. */
  | (ItemBase & { readonly status: 'done'; readonly file: LocalFile | null; readonly attachment: Attachment; readonly existing: boolean });

export interface AttachmentsState {
  readonly items: readonly DraftAttachment[];
}

export const initialAttachmentsState: AttachmentsState = { items: [] };

export type AttachmentsAction =
  | { readonly type: 'added'; readonly items: readonly { readonly key: string; readonly file: LocalFile; readonly preparing: boolean }[] }
  | { readonly type: 'prepared'; readonly key: string; readonly file: LocalFile }
  | { readonly type: 'started'; readonly key: string }
  | { readonly type: 'progress'; readonly key: string; readonly fraction: number }
  | { readonly type: 'uploaded'; readonly key: string; readonly attachment: Attachment }
  | { readonly type: 'failed'; readonly key: string; readonly error: UploadFailure }
  | { readonly type: 'retry'; readonly key: string }
  | { readonly type: 'removed'; readonly key: string }
  | { readonly type: 'alt-text'; readonly key: string; readonly text: string }
  /** Editing: the post's attachments, in order. Replaces everything. */
  | { readonly type: 'loaded'; readonly attachments: readonly Attachment[] }
  /** Sent with a chat message: the composer starts empty again. */
  | { readonly type: 'cleared' };

/** What the attachments go on: a post, or a chat message. Only some words differ. */
export type AttachmentTarget = 'post' | 'message';

/** Uploads that run at once; the rest wait their turn (the server allows 30 uploads a minute). */
export const MAX_CONCURRENT_UPLOADS = 2;

export function attachmentsReducer(state: AttachmentsState, action: AttachmentsAction): AttachmentsState {
  switch (action.type) {
    case 'added': {
      const room = Math.max(0, MEDIA_LIMITS.maxAttachments - state.items.length);
      const added = action.items
        .slice(0, room)
        .map(({ key, file, preparing }): DraftAttachment => (preparing ? { key, altText: '', status: 'preparing', file } : { key, altText: '', status: 'queued', file }));
      return added.length === 0 ? state : { items: [...state.items, ...added] };
    }
    case 'prepared':
      return update(state, action.key, (item) => (item.status === 'preparing' ? { key: item.key, altText: item.altText, status: 'queued', file: action.file } : item));
    case 'started':
      return update(state, action.key, (item) =>
        item.status === 'queued' ? { key: item.key, altText: item.altText, status: 'uploading', file: item.file, progress: 0 } : item,
      );
    case 'progress':
      return update(state, action.key, (item) =>
        item.status === 'uploading' ? { ...item, progress: Math.max(item.progress, Math.min(1, Math.max(0, action.fraction))) } : item,
      );
    case 'uploaded':
      return update(state, action.key, (item) =>
        item.status === 'uploading' || item.status === 'queued'
          ? { key: item.key, altText: item.altText, status: 'done', file: item.file, attachment: action.attachment, existing: false }
          : item,
      );
    case 'failed':
      return update(state, action.key, (item) =>
        item.status === 'preparing' || item.status === 'queued' || item.status === 'uploading'
          ? { key: item.key, altText: item.altText, status: 'failed', file: item.file, error: action.error }
          : item,
      );
    case 'retry':
      return update(state, action.key, (item) => (item.status === 'failed' ? { key: item.key, altText: item.altText, status: 'queued', file: item.file } : item));
    case 'removed': {
      const items = state.items.filter((item) => item.key !== action.key);
      return items.length === state.items.length ? state : { items };
    }
    case 'alt-text':
      return update(state, action.key, (item) => ({ ...item, altText: cleanAltText(action.text) }));
    case 'cleared':
      return state.items.length === 0 ? state : initialAttachmentsState;
    case 'loaded':
      return {
        items: action.attachments.slice(0, MEDIA_LIMITS.maxAttachments).map(
          (attachment): DraftAttachment => ({
            key: `existing:${attachment.id}`,
            altText: attachment.kind === 'image' ? cleanAltText(attachment.altText) : '',
            status: 'done',
            file: null,
            attachment,
            existing: true,
          }),
        ),
      };
  }
}

function update(state: AttachmentsState, key: string, change: (item: DraftAttachment) => DraftAttachment): AttachmentsState {
  let changed = false;
  const items = state.items.map((item) => {
    if (item.key !== key) return item;
    const next = change(item);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? { items } : state;
}

/** Line breaks and tabs become spaces and other control characters go; at most 1,000 code points. */
export function cleanAltText(text: string): string {
  const oneLine = text.replace(/\r\n?|[\n\t\u2028\u2029]/g, ' ').replace(/\p{Cc}/gu, '');
  return Array.from(oneLine).slice(0, MEDIA_LIMITS.altTextMaxLength).join('');
}

export interface AttachmentsSummary {
  readonly total: number;
  /** Preparing, waiting or uploading: the post waits for these. */
  readonly pending: number;
  readonly uploading: number;
  readonly failed: number;
  readonly done: number;
}

/**
 * Where screen-reader focus goes once the item at `index` has been taken out of the tray (`items` is
 * what's left): the item now in its place, or the one before it when it was the last. Null when none
 * is left, and focus goes back to the composer.
 */
export function focusAfterRemoval(items: readonly DraftAttachment[], index: number): string | null {
  return items[Math.min(index, items.length - 1)]?.key ?? null;
}

/** The line under the composer's attachments: what failed, what's still uploading, or how many there are. */
export function attachmentsStatus(summary: AttachmentsSummary, target: AttachmentTarget = 'post'): string {
  const verb = target === 'post' ? 'post' : 'send';
  if (summary.failed === 1) return `1 attachment wasn’t uploaded. Retry or remove it to ${verb}.`;
  if (summary.failed > 1) return `${summary.failed} attachments weren’t uploaded. Retry or remove them to ${verb}.`;
  if (summary.pending > 0) return `${summary.pending} of ${summary.total} still uploading…`;
  return `${summary.total} of ${MEDIA_LIMITS.maxAttachments} attachments`;
}

export function summarise(items: readonly DraftAttachment[]): AttachmentsSummary {
  let pending = 0;
  let uploading = 0;
  let failed = 0;
  let done = 0;
  for (const item of items) {
    if (item.status === 'done') done += 1;
    else if (item.status === 'failed') failed += 1;
    else {
      pending += 1;
      if (item.status === 'uploading') uploading += 1;
    }
  }
  return { total: items.length, pending, uploading, failed, done };
}

/** The queued items to start now, in order, keeping at most two uploads running. */
export function uploadsToStart(items: readonly DraftAttachment[]): string[] {
  const running = items.filter((item) => item.status === 'uploading').length;
  const free = Math.max(0, MAX_CONCURRENT_UPLOADS - running);
  return items
    .filter((item) => item.status === 'queued')
    .slice(0, free)
    .map((item) => item.key);
}

/** How many of `picked` files fit beside the current items, and how many don't. */
export function slotsFor(items: readonly DraftAttachment[], picked: number): { readonly accepted: number; readonly dropped: number } {
  const accepted = Math.min(picked, Math.max(0, MEDIA_LIMITS.maxAttachments - items.length));
  return { accepted, dropped: picked - accepted };
}

/** Said when a pick goes over the limit (a chat message takes as many as a post). */
export function limitNotice(dropped: number, target: AttachmentTarget = 'post'): string {
  return `You can attach up to ${MEDIA_LIMITS.maxAttachments} photos and files to a ${target}. ${dropped === 1 ? '1 wasn’t added.' : `${dropped} weren’t added.`}`;
}

/** The post's `attachments`: finished items in order, with each image's trimmed description. */
export function attachmentInputs(items: readonly DraftAttachment[]): AttachmentInput[] {
  return items.flatMap((item): AttachmentInput[] => {
    if (item.status !== 'done') return [];
    return item.attachment.kind === 'image' ? [{ id: item.attachment.id, altText: item.altText.trim() }] : [{ id: item.attachment.id }];
  });
}

/** Editing: true when the list differs from the post's: added, removed, reordered or redescribed. */
export function attachmentsChanged(initial: readonly Attachment[], items: readonly DraftAttachment[]): boolean {
  if (items.some((item) => item.status !== 'done')) return true;
  const now = attachmentInputs(items);
  if (now.length !== initial.length) return true;
  return initial.some((attachment, index) => {
    const input = now[index]!;
    return input.id !== attachment.id || (input.altText ?? '') !== (attachment.kind === 'image' ? attachment.altText.trim() : '');
  });
}

/** Why an upload failed, for the item's error, and whether Retry is worth offering. */
export function uploadFailure(error: ApiError): UploadFailure {
  switch (error.kind) {
    case 'network':
    case 'timeout':
      return { message: 'Couldn’t upload. Check your connection, then try again.', retryable: true };
    case 'aborted':
      return { message: 'The upload was cancelled.', retryable: true };
    case 'invalid-response':
      return { message: 'The server sent an unexpected answer. Try again.', retryable: true };
    case 'http':
      break;
  }
  if (error.status === 413 || error.code === 'upload_too_large') return { message: 'This file is too large to upload. Choose a smaller one.', retryable: false };
  if (error.status === 507 || error.code === 'storage_full') return { message: 'The server is out of storage space. Try again later.', retryable: true };
  // The server says which limit it is: too many a minute, or too much from one person at once.
  if (error.status === 429) return { message: error.detail ?? `Too many uploads at once. ${retryAfterText(error.retryAfterSeconds)}`, retryable: true };
  if (error.code === 'busy') return { message: error.detail ?? `The server is busy processing other images. ${retryAfterText(error.retryAfterSeconds)}`, retryable: true };
  const onFile = error.fieldErrors.find((problem) => problem.field === 'file');
  if (onFile !== undefined) return { message: onFile.message, retryable: false };
  const { title, detail } = apiErrorMessage(error);
  return { message: `${title}. ${detail}`, retryable: error.status >= 500 };
}
