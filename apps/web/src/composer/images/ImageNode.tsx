import {
  $applyNodeReplacement,
  $getState,
  $setState,
  addClassNamesToElement,
  createState,
  DecoratorNode,
  type EditorConfig,
  type LexicalNode
} from 'lexical';
import type {ReactNode} from 'react';
import {ImageBlock} from './ImageBlock';

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');

const draftKeyState = createState('draftKey', {parse: asString});
const attachmentIdState = createState('attachmentId', {parse: asString});
const altState = createState('alt', {parse: asString});

/**
 * Which of the post's attachments an image in the text is: the draft item's key, for an image
 * added while writing (known before the server has the file), or the attachment's ID, for an
 * image of the post being edited. One of the two is set.
 */
export interface ImageRef {
  draftKey: string | null;
  attachmentId: string | null;
}

/**
 * An image of the post, placed in its text: a block of its own, between paragraphs, written out
 * as `![alt](attachment:<id>)` (see markdown.ts). It holds only which attachment it shows and its
 * alt text; the upload's state lives with the post's other attachments (useDraftAttachments), and
 * ImageBlock shows it. One selectable block: arrow keys select it and move past it, and Delete or
 * Backspace removes it (ImagesPlugin).
 */
export class ImageNode extends DecoratorNode<ReactNode> {
  $config() {
    return this.config('beacon-image', {
      extends: DecoratorNode,
      stateConfigs: [
        {stateConfig: draftKeyState, flat: true},
        {stateConfig: attachmentIdState, flat: true},
        {stateConfig: altState, flat: true}
      ]
    });
  }

  createDOM(config: EditorConfig): HTMLElement {
    const element = document.createElement('div');
    addClassNamesToElement(element, (config.theme as {image?: string}).image);
    return element;
  }

  updateDOM(): false {
    return false;
  }

  isInline(): false {
    return false;
  }

  /** Images add nothing to the text (as they add nothing to a post's plain text). */
  getTextContent(): string {
    return '';
  }

  getRef(): ImageRef {
    const self = this.getLatest();
    return {
      draftKey: $getState(self, draftKeyState) || null,
      attachmentId: $getState(self, attachmentIdState) || null
    };
  }

  getAlt(): string {
    return $getState(this.getLatest(), altState);
  }

  setAlt(alt: string): this {
    return $setState(this, altState, alt);
  }

  decorate(): ReactNode {
    const {draftKey, attachmentId} = this.getRef();
    return (
      <ImageBlock
        nodeKey={this.getKey()}
        draftKey={draftKey}
        attachmentId={attachmentId}
        alt={this.getAlt()}
      />
    );
  }
}

export function $createImageNode({
  draftKey = null,
  attachmentId = null,
  alt = ''
}: {
  draftKey?: string | null;
  attachmentId?: string | null;
  alt?: string;
}): ImageNode {
  const node = $applyNodeReplacement(new ImageNode());
  $setState(node, draftKeyState, draftKey ?? '');
  $setState(node, attachmentIdState, attachmentId?.toLowerCase() ?? '');
  $setState(node, altState, alt);
  return node;
}

export function $isImageNode(node: LexicalNode | null | undefined): node is ImageNode {
  return node instanceof ImageNode;
}
