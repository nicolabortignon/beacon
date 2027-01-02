import {$insertNodeToNearestRoot} from '@lexical/utils';
import {
  $createNodeSelection,
  $createParagraphNode,
  $getRoot,
  $getSelection,
  $isDecoratorNode,
  $isElementNode,
  $isParagraphNode,
  $isRangeSelection,
  $isRootNode,
  $setSelection,
  type ElementNode,
  type LexicalNode,
  type PointType,
  type RangeSelection
} from 'lexical';
import {$isImageNode, type ImageNode, type ImageRef} from './ImageNode';
import type {PlacedRef} from './placement';

// What the editor does with the images in a post's text, inside Lexical updates (ComposerImages
// calls these from its commands and its buttons).

/** The nodes in the text that are images, in order: they're always top-level blocks. */
export function $imageRefs(): PlacedRef[] {
  return $getRoot()
    .getChildren()
    .filter($isImageNode)
    .map(node => ({nodeKey: node.getKey(), ...node.getRef()}));
}

/** Puts an image in the text at the caret, as a block of its own, and the caret after it. */
export function $insertImage(node: ImageNode): void {
  const selection = $getSelection();
  if ($isRangeSelection(selection) && selection.isCollapsed()) {
    const block = selection.anchor.getNode().getTopLevelElement();
    if ($isParagraphNode(block) && block.isEmpty()) {
      // An empty line takes the image, and stays after it to go on typing.
      block.insertBefore(node);
      block.selectStart();
      return;
    }
  }
  // Splits the block the caret is in (a paragraph, or a quote or list, which only hold text).
  $insertNodeToNearestRoot(node);
}

/** Whether `point` is at the start (or end) of `block`: nothing in it before (or after) it. */
function $isAtEdgeOf(point: PointType, block: ElementNode, isBackward: boolean): boolean {
  let node: LexicalNode = point.getNode();
  const size = $isElementNode(node) ? node.getChildrenSize() : node.getTextContentSize();
  if (point.offset !== (isBackward ? 0 : size)) return false;
  while (!node.is(block)) {
    if ((isBackward ? node.getPreviousSibling() : node.getNextSibling()) !== null) return false;
    const parent = node.getParent();
    if (parent === null) return false;
    node = parent;
  }
  return true;
}

/**
 * The image right before the caret (Backspace) or after it (Delete), with nothing between: the
 * caret is at the start (or end) of the block next to it.
 */
export function $imageBeside(
  selection: RangeSelection,
  isBackward: boolean
): {image: ImageNode; block: ElementNode} | null {
  if (!selection.isCollapsed()) return null;
  const node = selection.anchor.getNode();
  const block = $isRootNode(node) ? null : node.getTopLevelElement();
  if (block === null || !$isAtEdgeOf(selection.anchor, block, isBackward)) return null;
  const sibling = isBackward ? block.getPreviousSibling() : block.getNextSibling();
  return $isImageNode(sibling) ? {image: sibling, block} : null;
}

export function $selectNode(node: LexicalNode): void {
  const selection = $createNodeSelection();
  selection.add(node.getKey());
  $setSelection(selection);
}

/**
 * Takes `nodes` out of the text and puts the caret where they were: at the end of what was before
 * them (`backward`), or at the start of what was after them. Returns what they placed.
 */
export function $takeOut(
  nodes: readonly ImageNode[],
  direction: 'backward' | 'forward'
): ImageRef[] {
  // In document order (a node selection keeps the order nodes were selected in).
  const sorted = [...nodes].sort((a, b) => a.getIndexWithinParent() - b.getIndexWithinParent());
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) return [];
  const removing = new Set(nodes.map(node => node.getKey()));
  let previous = first.getPreviousSibling();
  while (previous !== null && removing.has(previous.getKey())) {
    previous = previous.getPreviousSibling();
  }
  let next = last.getNextSibling();
  while (next !== null && removing.has(next.getKey())) next = next.getNextSibling();
  const refs = sorted.map(node => node.getRef());
  for (const node of sorted) node.remove();
  const target = direction === 'backward' ? (previous ?? next) : (next ?? previous);
  if (target === null) {
    const paragraph = $createParagraphNode();
    $getRoot().append(paragraph);
    paragraph.select();
  } else if ($isDecoratorNode(target)) {
    $selectNode(target);
  } else if ($isElementNode(target)) {
    if (target === previous) target.selectEnd();
    else target.selectStart();
  }
  return refs;
}
