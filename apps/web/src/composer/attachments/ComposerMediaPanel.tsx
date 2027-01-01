import {useLexicalComposerContext} from '@lexical/react/LexicalComposerContext';
import {useCallback} from 'react';
import {refocus} from '../Toolbar';
import {AttachmentTray} from './AttachmentTray';
import {DraftLinkPreview} from './DraftLinkPreview';
import {FirstLinkPlugin, PasteFilesPlugin} from './plugins';
import type {ComposerMedia} from './useComposerMedia';

/**
 * The composer's attachments and link preview, below the text, with the editor's part in them
 * (pasting files, watching for the first link). Inside the editor's frame. What happens to them is
 * said through the shared announcer (ui/announce.ts).
 */
export function ComposerMediaPanel({media}: {media: ComposerMedia}) {
  const [editor] = useLexicalComposerContext();
  const backToText = useCallback(() => refocus(editor), [editor]);
  return (
    <>
      <PasteFilesPlugin onFiles={media.attachments.add} isDisabled={media.hasPoll} />
      <FirstLinkPlugin onChange={media.linkPreview.setLink} />
      <AttachmentTray
        attachments={media.attachments}
        limitNoteId={media.limitNoteId}
        onEmptied={backToText}
      />
      <DraftLinkPreview draft={media.linkPreview} onRemoved={backToText} />
    </>
  );
}
