import {useLexicalComposerContext} from '@lexical/react/LexicalComposerContext';
import {ActionButton, Divider, FileTrigger, Tooltip, TooltipTrigger} from '@react-spectrum/s2';
import ImageAddIcon from '@react-spectrum/s2/icons/ImageAdd';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {refocus} from '../Toolbar';
import {useComposerImages} from './context';

const LABEL = 'Insert image';

/** The images a post can place in its text, as the server keeps them (it sniffs the bytes). */
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/**
 * The toolbar's last button, after a divider: picks images (several at a time) to place in the
 * text at the caret, each on its own line, uploading as attachments of the post. Only where the
 * post can have attachments (new posts and edits); off while it has a poll, and once it has the
 * most attachments a post can have, which the attachment tray then says, and the button cites.
 */
export function InsertImageButton() {
  const [editor] = useLexicalComposerContext();
  const images = useComposerImages();
  const media = images?.media;
  if (!images || !media) return null;
  return (
    <>
      <span className={style({display: 'flex', height: 20, marginX: 4})}>
        <Divider orientation="vertical" size="S" />
      </span>
      <FileTrigger
        allowsMultiple
        acceptedFileTypes={IMAGE_TYPES}
        onSelect={files => {
          if (!files) return;
          images.insertFiles(Array.from(files));
          refocus(editor);
        }}>
        <TooltipTrigger>
          <ActionButton
            isQuiet
            size="S"
            isDisabled={media.hasPoll || media.isFull}
            aria-label={LABEL}
            aria-describedby={media.isFull ? media.limitNoteId : undefined}>
            <ImageAddIcon />
          </ActionButton>
          <Tooltip>{LABEL}</Tooltip>
        </TooltipTrigger>
      </FileTrigger>
    </>
  );
}
