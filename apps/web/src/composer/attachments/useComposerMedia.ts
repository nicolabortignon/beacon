import {type Attachment, type LinkPreview, MEDIA_LIMITS} from '@beacon/core';
import {useCallback, useId} from 'react';
import {useAnnouncer} from './announcer';
import {useDraftAttachments} from './useDraftAttachments';
import {useFileDrop} from './useFileDrop';
import {useLinkPreviewDraft} from './useLinkPreviewDraft';

/**
 * What a post being written carries besides its text: attachments (picked, dropped or pasted) and
 * its link preview, with what screen readers hear about them. A post has either attachments or a
 * poll (`hasPoll`), never both; and no link preview with either.
 */
export function useComposerMedia({
  hasPoll = false,
  edit
}: {
  hasPoll?: boolean;
  /** The post being edited. */
  edit?: {
    body: string;
    attachments: readonly Attachment[];
    linkPreview: LinkPreview | null;
    linkPreviewOff: boolean;
  };
} = {}) {
  const {message, announce} = useAnnouncer();
  const attachments = useDraftAttachments({initial: edit?.attachments, announce});
  const linkPreview = useLinkPreviewDraft({
    isSuppressed: hasPoll || attachments.items.length > 0,
    edit: edit && {
      body: edit.body,
      linkPreview: edit.linkPreview,
      linkPreviewOff: edit.linkPreviewOff
    }
  });
  const drop = useFileDrop({onFiles: attachments.add, isDisabled: hasPoll});
  const isFull = attachments.items.length >= MEDIA_LIMITS.maxAttachments;
  const limitNoteId = useId();
  const {reset: resetAttachments} = attachments;
  const {reset: resetLinkPreview} = linkPreview;
  const reset = useCallback(() => {
    resetAttachments();
    resetLinkPreview();
  }, [resetAttachments, resetLinkPreview]);
  return {attachments, linkPreview, drop, hasPoll, isFull, limitNoteId, message, announce, reset};
}

export type ComposerMedia = ReturnType<typeof useComposerMedia>;
