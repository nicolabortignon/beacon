import type { Attachment } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { file, photo } from '../../test/chatFixtures';
import type { DraftAttachment, LocalFile } from '../attachments/state';
import { attachmentInputsOf, CHAT_MEDIA_MAX_WIDTH, chatMediaWidth, messageAttachmentSummary, outgoingAttachments, sendBlockedReason } from './attachments';

const local: LocalFile = { uri: 'file:///staged/k/a.jpg', name: 'a.jpg', mimeType: 'image/jpeg', kind: 'image', size: 1000, width: 800, height: 600 };
const done = (key: string, attachment: Attachment, altText = ''): DraftAttachment => ({ key, altText, status: 'done', file: local, attachment, existing: false });

describe('outgoingAttachments', () => {
  it('takes the finished uploads in order, each image with its trimmed description', () => {
    const items: DraftAttachment[] = [
      done('k1', photo('m-1'), '  A cat on a sofa '),
      { key: 'k2', altText: '', status: 'uploading', file: local, progress: 0.5 },
      done('k3', file('m-3'), 'ignored for files'),
      { key: 'k4', altText: '', status: 'failed', file: local, error: { message: 'No', retryable: true } },
    ];
    expect(outgoingAttachments(items)).toEqual([{ ...photo('m-1'), altText: 'A cat on a sofa' }, file('m-3')]);
  });
});

describe('attachmentInputsOf', () => {
  it('sends each attachment’s id, with a description for images only', () => {
    expect(attachmentInputsOf([photo('m-1', 'A cat'), file('m-2'), photo('m-3')])).toEqual([{ id: 'm-1', altText: 'A cat' }, { id: 'm-2' }, { id: 'm-3', altText: '' }]);
    expect(attachmentInputsOf([])).toEqual([]);
  });
});

describe('messageAttachmentSummary', () => {
  it('says what a message’s attachments are, from their kinds', () => {
    expect(messageAttachmentSummary([photo('m-1')])).toBe('Photo');
    expect(messageAttachmentSummary([photo('m-1'), photo('m-2')])).toBe('2 photos');
    expect(messageAttachmentSummary([file('m-1')])).toBe('File');
    expect(messageAttachmentSummary([photo('m-1'), file('m-2'), file('m-3')])).toBe('3 attachments');
    expect(messageAttachmentSummary([])).toBeUndefined();
  });
});

describe('chatMediaWidth', () => {
  it('is as wide as a bubble can be on a phone: 80% of the thread inside its padding', () => {
    expect(chatMediaWidth(390, 12, 0.8)).toBe(292);
    expect(chatMediaWidth(320, 12, 0.8)).toBe(236);
  });

  it('stays a photo’s size on a tablet', () => {
    expect(CHAT_MEDIA_MAX_WIDTH).toBe(320);
    expect(chatMediaWidth(1024, 12, 0.8)).toBe(320);
  });

  it('is never below nothing', () => {
    expect(chatMediaWidth(10, 12, 0.8)).toBe(0);
  });
});

describe('sendBlockedReason', () => {
  const summary = (pending: number, failed: number, done = 1) => ({ total: pending + failed + done, pending, uploading: pending, failed, done });

  it('holds Send while uploads finish, saying so in the tray’s words', () => {
    expect(sendBlockedReason(summary(1, 0))).toBe('1 of 2 still uploading…');
  });

  it('holds Send while an upload has failed, until it’s retried or removed', () => {
    expect(sendBlockedReason(summary(0, 1))).toBe('1 attachment wasn’t uploaded. Retry or remove it to send.');
  });

  it('lets Send go once every upload has finished, or there are none', () => {
    expect(sendBlockedReason(summary(0, 0))).toBeUndefined();
    expect(sendBlockedReason(summary(0, 0, 0))).toBeUndefined();
  });
});
