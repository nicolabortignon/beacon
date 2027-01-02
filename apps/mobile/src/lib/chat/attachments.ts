// A chat message's attachments, without React: what the composer hands the outbox when a message is
// sent, what the request carries, what screen readers and previews call them, how wide the thread
// draws them, and when Send waits for uploads. The uploads themselves are the post composer's
// (attachments/), reused. Pure, so it can be unit-tested in Node.

import { attachmentSummary, type Attachment, type AttachmentInput } from '@beacon/core';
import { attachmentsStatus, type AttachmentsSummary, type DraftAttachment } from '../attachments/state';

/**
 * What goes with a message being sent: the composer's finished uploads in order, each image with its
 * description trimmed (files have none). The outbox keeps them with the message, to send and to show.
 */
export function outgoingAttachments(items: readonly DraftAttachment[]): Attachment[] {
  return items.flatMap((item): Attachment[] =>
    item.status === 'done' ? [{ ...item.attachment, altText: item.attachment.kind === 'image' ? item.altText.trim() : '' }] : [],
  );
}

/** The request's `attachments`: each one's ID, in order, with a description for images only. */
export function attachmentInputsOf(attachments: readonly Attachment[]): AttachmentInput[] {
  return attachments.map((attachment) => (attachment.kind === 'image' ? { id: attachment.id, altText: attachment.altText } : { id: attachment.id }));
}

/** What a message's attachments are, for the thread ("Photo", "2 files", "3 attachments"); undefined without any. */
export function messageAttachmentSummary(attachments: readonly Attachment[]): string | undefined {
  return attachmentSummary(attachments.length, attachments.map((attachment) => attachment.kind)) ?? undefined;
}

/** A message's images and files are never wider than this, so a photo stays photo-sized on a tablet. */
export const CHAT_MEDIA_MAX_WIDTH = 320;

/**
 * How wide the thread draws a message's attachments: as wide as a bubble can be (`bubbleShare` of the
 * thread inside its side padding: the kit's `BUBBLE_MAX_WIDTH_RATIO`), at most 320 points, in whole
 * points.
 */
export function chatMediaWidth(windowWidth: number, threadPadding: number, bubbleShare: number): number {
  return Math.max(0, Math.min(CHAT_MEDIA_MAX_WIDTH, Math.floor((windowWidth - 2 * threadPadding) * bubbleShare)));
}

/**
 * Why Send waits although there's something to send: an upload is still on its way, or failed and
 * must be retried or removed. The tray's status line, in its words; undefined when Send can go.
 */
export function sendBlockedReason(summary: AttachmentsSummary): string | undefined {
  return summary.pending > 0 || summary.failed > 0 ? attachmentsStatus(summary, 'message') : undefined;
}
