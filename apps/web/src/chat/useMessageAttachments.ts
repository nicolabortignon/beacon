import {CHAT_LIMITS} from '@beacon/core';
import {useId} from 'react';
import {useDraftAttachments} from '../composer/attachments/useDraftAttachments';
import {useFileDrop} from '../composer/attachments/useFileDrop';
import {announce} from '../ui/announce';

/** Why a message waits while its files upload. */
export const UPLOADING_REASON = 'You can send once your files have uploaded.';

/** Why a message waits while an upload has failed: the words posts' composer uses. */
export const FAILED_UPLOADS_REASON = 'Some files weren’t uploaded. Try them again or remove them.';

/**
 * The files being attached to a chat message, with posts' upload code: each uploads as soon as
 * it's picked, dropped or pasted, with its progress, cancelling, removing, trying again and image
 * descriptions, said through the shared announcer. Up to CHAT_LIMITS.attachmentsPerMessage.
 * `sendBlockedReason` says why the message can't go yet (files on their way, or one that failed);
 * once they're all up, it goes, with no text if need be. While `isDisabled` (the reader can't
 * send), drops are ignored. When the conversation goes, its new uploads are deleted.
 */
export function useMessageAttachments({isDisabled = false}: {isDisabled?: boolean} = {}) {
  const attachments = useDraftAttachments({
    announce,
    limit: CHAT_LIMITS.attachmentsPerMessage,
    // Nothing keeps a message's draft once its conversation goes.
    discardsWhenGone: true
  });
  const drop = useFileDrop({onFiles: attachments.add, isDisabled});
  const limitNoteId = useId();
  const isFull = attachments.items.length >= attachments.limit;
  const sendBlockedReason = attachments.isUploading
    ? UPLOADING_REASON
    : attachments.hasFailed
      ? FAILED_UPLOADS_REASON
      : undefined;
  return {attachments, drop, limitNoteId, isFull, sendBlockedReason};
}

export type MessageAttachments = ReturnType<typeof useMessageAttachments>;
