import type {Attachment} from '@beacon/core';
import type {NodeKey} from 'lexical';
import {createContext, useContext} from 'react';
import type {ComposerMedia} from '../attachments/useComposerMedia';

/** What the images in a post's text need from the editor around them (see ComposerImages). */
export interface ComposerImagesValue {
  /**
   * The attachments of the post being written or edited, with their uploads; null where the
   * editor has none (an unsent post's text, whose attachments can't change there).
   */
  media: ComposerMedia | null;
  /** An unsent post's attachments, to show its placed images; null when not known. */
  attachments: readonly Attachment[] | null;
  /** For each image node that places an image, the draft item's key (see placementsOf). */
  placements: ReadonlyMap<NodeKey, string>;
  /** Adds files: images go in the text at the caret, anything else to the attachments. */
  insertFiles: (files: readonly File[]) => void;
  /**
   * Takes an image out of the text, and its attachment out of the post, then puts the caret in the
   * text where it was: before it (`backward`) or after it.
   */
  removeImage: (nodeKey: NodeKey, direction: 'backward' | 'forward') => void;
  /** Sets an image's alt text, in the text and as its attachment's description. */
  setAlt: (nodeKey: NodeKey, alt: string) => void;
}

export const ComposerImagesContext = createContext<ComposerImagesValue | null>(null);

/** The editor's images, or null in an editor without them. */
export function useComposerImages(): ComposerImagesValue | null {
  return useContext(ComposerImagesContext);
}
