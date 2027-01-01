import {ActionButton, FileTrigger, Tooltip, TooltipTrigger} from '@react-spectrum/s2';
import AttachIcon from '@react-spectrum/s2/icons/Attach';

/**
 * Opens the file picker, for images and files alike, several at a time. Off while the post has a
 * poll: a poll post can't have attachments.
 */
export function AttachButton({
  onFiles,
  isDisabled = false
}: {
  onFiles: (files: File[]) => void;
  isDisabled?: boolean;
}) {
  return (
    <FileTrigger allowsMultiple onSelect={files => files && onFiles(Array.from(files))}>
      <TooltipTrigger>
        <ActionButton isQuiet isDisabled={isDisabled} aria-label="Attach images or files">
          <AttachIcon />
        </ActionButton>
        <Tooltip>Attach images or files</Tooltip>
      </TooltipTrigger>
    </FileTrigger>
  );
}
