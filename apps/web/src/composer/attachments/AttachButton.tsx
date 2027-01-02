import {ActionButton, FileTrigger, Tooltip, TooltipTrigger} from '@react-spectrum/s2';
import AttachIcon from '@react-spectrum/s2/icons/Attach';
import type {ComposerMedia} from './useComposerMedia';

const LABEL = 'Attach images or files';

/**
 * Opens the file picker, for images and files alike, several at a time. Off while the post has a
 * poll (a poll post can't have attachments), and once it has the most files a post can have,
 * which the tray then says, and the button cites. (A turned-off button shows no tooltip, so the
 * tray's note is what says why.) A chat message's composer gives the same, without a poll.
 */
export function AttachButton({
  media
}: {
  media: Pick<ComposerMedia, 'attachments' | 'isFull' | 'limitNoteId'> & {hasPoll?: boolean};
}) {
  const {attachments, hasPoll = false, isFull, limitNoteId} = media;
  return (
    <FileTrigger
      allowsMultiple
      onSelect={files => files && attachments.add(Array.from(files))}>
      <TooltipTrigger>
        <ActionButton
          isQuiet
          isDisabled={hasPoll || isFull}
          aria-label={LABEL}
          aria-describedby={isFull ? limitNoteId : undefined}>
          <AttachIcon />
        </ActionButton>
        <Tooltip>{LABEL}</Tooltip>
      </TooltipTrigger>
    </FileTrigger>
  );
}

/** The attach button's place while the editor loads: the same size, not yet usable. */
export function AttachButtonPlaceholder() {
  return (
    <ActionButton isQuiet isDisabled aria-label={LABEL}>
      <AttachIcon />
    </ActionButton>
  );
}
