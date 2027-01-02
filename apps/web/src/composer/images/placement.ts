import type {NodeKey} from 'lexical';
import type {DraftAttachment} from '../attachments/useDraftAttachments';
import type {ImageRef} from './ImageNode';

// Which of the post's attachments the images in its text show. Nothing here is stored: it's
// worked out from the editor's image nodes and the attachments being written, whenever either
// changes, so undo, redo, cut and paste need no bookkeeping.

/** An image node in the text, in document order. */
export interface PlacedRef extends ImageRef {
  nodeKey: NodeKey;
}

/** The draft item an image in the text shows, if it's still among the post's attachments. */
export function itemOf(
  items: readonly DraftAttachment[],
  {draftKey, attachmentId}: ImageRef
): DraftAttachment | undefined {
  if (draftKey !== null) return items.find(item => item.key === draftKey);
  if (attachmentId !== null) return items.find(item => item.attachment?.id === attachmentId);
  return undefined;
}

/**
 * The ID of the attachment an image in the text places, once the server has it as an image; null
 * while it's uploading, when it failed or turned out to be a file, and when it's no longer among
 * the post's attachments.
 */
export function placeableId(items: readonly DraftAttachment[], ref: ImageRef): string | null {
  const item = itemOf(items, ref);
  return item?.status === 'uploaded' && item.kind === 'image' && item.attachment
    ? item.attachment.id
    : null;
}

/**
 * For each image node that places one of the post's images, by node key, the draft item's key:
 * the first node of each item, in document order. A later node of the same item (a copy pasted)
 * places nothing, as the server takes each image once.
 */
export function placementsOf(
  refs: readonly PlacedRef[],
  items: readonly DraftAttachment[]
): ReadonlyMap<NodeKey, string> {
  const placements = new Map<NodeKey, string>();
  const taken = new Set<string>();
  for (const ref of refs) {
    const item = itemOf(items, ref);
    if (!item || item.kind !== 'image' || taken.has(item.key)) continue;
    taken.add(item.key);
    placements.set(ref.nodeKey, item.key);
  }
  return placements;
}
