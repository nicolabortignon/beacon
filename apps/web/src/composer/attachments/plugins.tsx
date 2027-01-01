import {MEDIA_LIMITS} from '@beacon/core';
import {useLexicalComposerContext} from '@lexical/react/LexicalComposerContext';
import {COMMAND_PRIORITY_HIGH, PASTE_COMMAND} from 'lexical';
import {useEffect, useRef} from 'react';
import {$exportBody} from '../markdown';
import {firstLinkOf} from './useLinkPreviewDraft';

// The editor's side of attaching: pasted files, and the first link for a preview. These load with
// Lexical, in the composer's chunk.

/**
 * Pasted files (a screenshot, an image copied from a page) become attachments. Not when the
 * clipboard also has text: office apps copy a picture of the text along with it, and the text is
 * what was meant.
 */
export function PasteFilesPlugin({
  onFiles,
  isDisabled = false
}: {
  onFiles: (files: File[]) => void;
  isDisabled?: boolean;
}) {
  const [editor] = useLexicalComposerContext();
  const latest = useRef({onFiles, isDisabled});
  useEffect(() => {
    latest.current = {onFiles, isDisabled};
  });
  useEffect(
    () =>
      editor.registerCommand(
        PASTE_COMMAND,
        event => {
          const data = 'clipboardData' in event ? event.clipboardData : null;
          if (!data || latest.current.isDisabled) return false;
          const files = Array.from(data.files ?? []);
          if (files.length === 0) return false;
          const text = Array.from(data.types ?? []).includes('text/plain')
            ? data.getData('text/plain')
            : '';
          if (text.trim() !== '') return false;
          event.preventDefault();
          latest.current.onFiles(files);
          return true;
        },
        COMMAND_PRIORITY_HIGH
      ),
    [editor]
  );
  return null;
}

/**
 * Reports the body's first link once typing has stopped for
 * MEDIA_LIMITS.linkPreviewDebounceMs, and once for the text the editor starts with.
 */
export function FirstLinkPlugin({onChange}: {onChange: (link: string | null) => void}) {
  const [editor] = useLexicalComposerContext();
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const body = editor.getEditorState().read(() => $exportBody());
        latest.current(firstLinkOf(body));
      }, MEDIA_LIMITS.linkPreviewDebounceMs);
    };
    schedule();
    const stop = editor.registerUpdateListener(({dirtyElements, dirtyLeaves}) => {
      // Moving the caret changes nothing.
      if (dirtyElements.size > 0 || dirtyLeaves.size > 0) schedule();
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [editor]);
  return null;
}
