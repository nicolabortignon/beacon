import {useLexicalComposerContext} from '@lexical/react/LexicalComposerContext';
import {useCallback, useMemo} from 'react';
import {useComposerImages} from '../images/context';
import {refocus} from '../Toolbar';
import {AttachmentTray} from './AttachmentTray';
import {DraftLinkPreview} from './DraftLinkPreview';
import {FirstLinkPlugin, PasteFilesPlugin} from './plugins';
import type {ComposerMedia} from './useComposerMedia';

/**
 * The composer's attachments and link preview, below the text, with the editor's part in them
 * (pasting files, watching for the first link). Inside the editor's frame. Pasted images go in the
 * text at the caret, and the images placed in the text show there, not in the tray. What happens
 * to them is said through the shared announcer (ui/announce.ts).
 */
export function ComposerMediaPanel({media}: {media: ComposerMedia}) {
  const [editor] = useLexicalComposerContext();
  const images = useComposerImages();
  const backToText = useCallback(() => refocus(editor), [editor]);
  const placements = images?.placements;
  const placed = useMemo(() => new Set(placements?.values()), [placements]);
  return (
    <>
      <PasteFilesPlugin
        onFiles={images?.insertFiles ?? media.attachments.add}
        isDisabled={media.hasPoll}
      />
      <FirstLinkPlugin onChange={media.linkPreview.setLink} />
      <AttachmentTray
        attachments={media.attachments}
        placed={placed}
        limitNoteId={media.limitNoteId}
        onEmptied={backToText}
      />
      <DraftLinkPreview draft={media.linkPreview} onRemoved={backToText} />
    </>
  );
}
