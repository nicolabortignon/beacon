import {type Attachment, cleanImageAlt} from '@beacon/core';
import {useLexicalComposerContext} from '@lexical/react/LexicalComposerContext';
import {DRAG_DROP_PASTE} from '@lexical/rich-text';
import {mergeRegister} from '@lexical/utils';
import {
  $createParagraphNode,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isNodeSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isRootNode,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_LOW,
  DROP_COMMAND,
  type EditorState,
  KEY_BACKSPACE_COMMAND,
  KEY_DELETE_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_TAB_COMMAND,
  type NodeKey
} from 'lexical';
import {type ReactNode, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {announce} from '../../ui/announce';
import type {DraftAttachment} from '../attachments/useDraftAttachments';
import type {ComposerMedia} from '../attachments/useComposerMedia';
import {refocus} from '../Toolbar';
import {ComposerImagesContext, type ComposerImagesValue} from './context';
import {takeDrop} from './drops';
import {$imageBeside, $imageRefs, $insertImage, $selectNode, $takeOut} from './imageCommands';
import {$createImageNode, $isImageNode, ImageNode, type ImageRef} from './ImageNode';
import {itemOf, type PlacedRef, placementsOf} from './placement';

// The images in a post's text, for every post editor (new posts, edits and unsent posts): what
// they show and what happens to them. An image node only says which attachment it places; here
// that's matched with the attachments being written, whose uploads, progress, failures and alt
// text the node shows (ImageBlock).
//
// - Inserting (the toolbar's Insert image, pasting or dropping images into the text): the files
//   are added to the post's attachments, and each image gets a node of its own at the caret.
// - Removing an image (its Remove button, or Delete or Backspace with it selected) removes its
//   attachment too, as the tray's Remove does. An image taken out by other edits (a selection
//   deleted or cut over it) stays attached, and goes back to the tray until it's put back.
// - Removing an attachment removes its image from the text. An image whose attachment has gone
//   (brought back by undo, say) shows that, and writes nothing (see markdown.ts).
// - Keyboard: arrow keys select an image and move past it (Lexical's rich text); Backspace at the
//   start of the line after an image, or Delete at the end of the line before it, selects it
//   first; Delete or Backspace then removes it; Tab goes to its buttons, whose keys stay theirs.

function sameRefs(a: readonly PlacedRef[], b: readonly PlacedRef[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (ref, index) =>
        ref.nodeKey === b[index]!.nodeKey &&
        ref.draftKey === b[index]!.draftKey &&
        ref.attachmentId === b[index]!.attachmentId
    )
  );
}

/**
 * The images in a post's text: the context their nodes read (what each shows), and the editor's
 * part (inserting, removing, keys). Inside the editor, around its content. `media` is the post's
 * attachments when it can change them (new posts and edits); an unsent post's editor passes its
 * fixed `attachments` instead, to show its images.
 */
export function ComposerImages({
  media = null,
  attachments = null,
  children
}: {
  media?: ComposerMedia | null;
  attachments?: readonly Attachment[] | null;
  children: ReactNode;
}) {
  const [editor] = useLexicalComposerContext();
  const [refs, setRefs] = useState<readonly PlacedRef[]>(() =>
    editor.getEditorState().read($imageRefs)
  );
  // For handlers registered once: the attachments as they are now.
  const latest = useRef(media);
  useEffect(() => {
    latest.current = media;
  });

  useEffect(() => {
    const show = (state: EditorState) => {
      const next = state.read($imageRefs);
      setRefs(previous => (sameRefs(previous, next) ? previous : next));
    };
    show(editor.getEditorState());
    return mergeRegister(
      editor.registerUpdateListener(({editorState}) => show(editorState)),
      // Images are blocks at the top level, however they arrive (pasted into a list, say).
      editor.registerNodeTransform(ImageNode, node => {
        const parent = node.getParent();
        if (parent === null || $isRootNode(parent)) return;
        node.getTopLevelElement()?.insertAfter(node);
      })
    );
  }, [editor]);

  const items = media?.attachments.items;
  const placements = useMemo(() => placementsOf(refs, items ?? []), [refs, items]);

  /** Takes the attachments of removed images out of the post, or says they've gone. */
  const dropAttachments = useCallback((removed: readonly ImageRef[], remaining: ImageRef[]) => {
    const current = latest.current;
    const list = current?.attachments.latest() ?? [];
    let dropped = false;
    for (const ref of removed) {
      const item = itemOf(list, ref);
      // A copy still in the text keeps it.
      if (!item || remaining.some(other => itemOf(list, other)?.key === item.key)) continue;
      if (item.status === 'uploading') current!.attachments.cancel(item.key);
      else current!.attachments.remove(item.key);
      dropped = true;
    }
    if (!dropped && removed.length > 0) {
      announce(removed.length === 1 ? 'Image removed.' : `${removed.length} images removed.`);
    }
  }, []);

  const insertFiles = useCallback(
    (files: readonly File[]) => {
      const current = latest.current;
      if (!current || current.hasPoll || files.length === 0) return;
      const images = current.attachments
        .add(files)
        .filter((item: DraftAttachment) => item.kind === 'image');
      if (images.length === 0) return;
      editor.update(() => {
        for (const item of images) $insertImage($createImageNode({draftKey: item.key}));
      });
    },
    [editor]
  );

  const removeImage = useCallback(
    (nodeKey: NodeKey, direction: 'backward' | 'forward') => {
      let removed: ImageRef[] = [];
      let remaining: ImageRef[] = [];
      editor.update(
        () => {
          const node = $getNodeByKey(nodeKey);
          if (!$isImageNode(node)) return;
          removed = $takeOut([node], direction);
          remaining = $imageRefs();
        },
        {discrete: true}
      );
      dropAttachments(removed, remaining);
      refocus(editor);
    },
    [editor, dropAttachments]
  );

  const setAlt = useCallback(
    (nodeKey: NodeKey, alt: string) => {
      const clean = cleanImageAlt(alt);
      let ref: ImageRef | null = null;
      editor.update(
        () => {
          const node = $getNodeByKey(nodeKey);
          if (!$isImageNode(node)) return;
          node.setAlt(clean);
          ref = node.getRef();
        },
        {discrete: true}
      );
      const current = latest.current;
      const item = ref && current ? itemOf(current.attachments.latest(), ref) : undefined;
      // Its description too: it keeps it if it goes back to the grid, and older apps show it.
      if (item) current!.attachments.setAltText(item.key, clean);
    },
    [editor]
  );

  // The editor's part: files dropped or pasted into the text, and keys.
  useEffect(() => {
    // The drop under way, between Lexical's DROP_COMMAND and the files it passes on.
    let dropping: DragEvent | null = null;
    const onDelete = (isBackward: boolean) => (event: KeyboardEvent | null) => {
      const selection = $getSelection();
      if ($isNodeSelection(selection)) {
        const nodes = selection.getNodes();
        if (nodes.length === 0 || !nodes.every($isImageNode)) return false;
        event?.preventDefault();
        const removed = $takeOut(nodes, isBackward ? 'backward' : 'forward');
        dropAttachments(removed, $imageRefs());
        return true;
      }
      if (!$isRangeSelection(selection)) return false;
      const beside = $imageBeside(selection, isBackward);
      if (!beside) return false;
      // Selected first, so a key pressed once too often doesn't take an image away unseen.
      event?.preventDefault();
      if ($isParagraphNode(beside.block) && beside.block.isEmpty()) beside.block.remove();
      $selectNode(beside.image);
      return true;
    };
    return mergeRegister(
      editor.registerCommand(
        DROP_COMMAND,
        event => {
          dropping = event;
          return false;
        },
        COMMAND_PRIORITY_LOW
      ),
      // Rich text puts the caret at the drop point (or keeps it, where it can't), then passes on
      // the files dropped or pasted.
      editor.registerCommand(
        DRAG_DROP_PASTE,
        files => {
          const event = dropping;
          dropping = null;
          const current = latest.current;
          if (!current || current.hasPoll) return false;
          if (event) takeDrop(event);
          insertFiles(files);
          return true;
        },
        COMMAND_PRIORITY_LOW
      ),
      // Keys pressed on an image's buttons are the buttons' (Enter, Space), not the text's.
      editor.registerCommand(
        KEY_DOWN_COMMAND,
        event => {
          const target = event.target;
          if (!(target instanceof HTMLElement) || target === editor.getRootElement()) return false;
          return $isImageNode($getNearestNodeFromDOMNode(target));
        },
        COMMAND_PRIORITY_CRITICAL
      ),
      editor.registerCommand(KEY_BACKSPACE_COMMAND, onDelete(true), COMMAND_PRIORITY_LOW),
      editor.registerCommand(KEY_DELETE_COMMAND, onDelete(false), COMMAND_PRIORITY_LOW),
      // Tab from a selected image goes to its buttons.
      editor.registerCommand(
        KEY_TAB_COMMAND,
        event => {
          const selection = $getSelection();
          if (event.shiftKey || !$isNodeSelection(selection)) return false;
          const [node, ...others] = selection.getNodes();
          if (!$isImageNode(node) || others.length > 0) return false;
          const button = editor.getElementByKey(node.getKey())?.querySelector('button');
          if (!button) return false;
          event.preventDefault();
          button.focus();
          return true;
        },
        COMMAND_PRIORITY_LOW
      )
    );
  }, [editor, insertFiles, dropAttachments]);

  // An attachment taken out of the post (or that turned out to be a file, which can't go in the
  // text) takes its images out of the text.
  const previousItems = useRef(items ?? []);
  useEffect(() => {
    const before = previousItems.current;
    const now = items ?? [];
    previousItems.current = now;
    const gone = before.filter(item => !now.some(other => other.key === item.key));
    const files = now.filter(
      item =>
        item.kind === 'file' &&
        before.some(old => old.key === item.key && old.kind === 'image')
    );
    const leaving = [...gone, ...files];
    if (leaving.length === 0) return;
    let moved: DraftAttachment[] = [];
    editor.update(
      () => {
        const root = $getRoot();
        for (const node of root.getChildren()) {
          if (!$isImageNode(node)) continue;
          const item = itemOf(leaving, node.getRef());
          if (!item) continue;
          node.remove();
          if (files.includes(item)) moved.push(item);
        }
        if (root.isEmpty()) root.append($createParagraphNode());
      },
      {discrete: true, tag: 'history-merge'}
    );
    moved = [...new Set(moved)];
    for (const item of moved) {
      announce(`${item.name} isn’t an image, so it’s attached below the text instead.`);
    }
  }, [editor, items]);

  const value = useMemo<ComposerImagesValue>(
    () => ({media, attachments, placements, insertFiles, removeImage, setAlt}),
    [media, attachments, placements, insertFiles, removeImage, setAlt]
  );
  return <ComposerImagesContext.Provider value={value}>{children}</ComposerImagesContext.Provider>;
}
