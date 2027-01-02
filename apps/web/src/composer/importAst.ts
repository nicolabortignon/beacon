import {type Block, type Inline, parseBeaconMarkdown} from '@beacon/core';
import {$createCodeNode} from '@lexical/code-core';
import {$createAutoLinkNode, $createLinkNode} from '@lexical/link';
import {$createListItemNode, $createListNode, type ListNode} from '@lexical/list';
import {$createHorizontalRuleNode} from '@lexical/react/LexicalHorizontalRuleNode';
import {$createHeadingNode, $createQuoteNode} from '@lexical/rich-text';
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $generateNodesFromRawText,
  $getEditor,
  $getRoot,
  type LexicalNode,
  type TextFormatType,
  type TextNode
} from 'lexical';
import {$createImageNode, $isImageNode, ImageNode} from './images/ImageNode';
import {$createLiteralHashNode} from './LiteralHashNode';
import {hashtagsIn} from './markdown';
import {$createMentionNode} from './MentionNode';

type ImageBlock = Extract<Block, {type: 'image'}>;

export interface ImportOptions {
  /**
   * Whether an image block's attachment is one of the post's images (when editing a post). Those
   * that aren't, and a second placement of one, read as their alt text, as readers see them.
   * Without it, every image block is placed.
   */
  isPlaceable?: (attachmentId: string) => boolean;
}

/**
 * Which image blocks become image nodes, in the import under way: none in an editor without them
 * (the comment editor), where they read as their alt text; otherwise, with `isPlaceable`, each of
 * the post's images once. Image nodes are blocks of their own at the top level, so those found in
 * a quote or a list wait in `hoisted` to follow it.
 */
class Images {
  private readonly placed = new Set<string>();
  readonly hoisted: LexicalNode[] = [];

  constructor(
    readonly enabled: boolean,
    private readonly isPlaceable: ImportOptions['isPlaceable']
  ) {}

  /** The image node for `block`, or null when it reads as its alt text. */
  $take(block: ImageBlock): ImageNode | null {
    if (!this.enabled) return null;
    if (this.isPlaceable) {
      if (!this.isPlaceable(block.attachmentId) || this.placed.has(block.attachmentId)) {
        return null;
      }
      this.placed.add(block.attachmentId);
    }
    return $createImageNode({attachmentId: block.attachmentId, alt: block.alt});
  }

  /** Whether `block` is an image moved out of the quote or list it's in (into `hoisted`). */
  $hoists(block: Block): boolean {
    if (block.type !== 'image') return false;
    const node = this.$take(block);
    if (node) this.hoisted.push(node);
    return node !== null;
  }
}

/**
 * Builds the editor's content from a post's Beacon Markdown AST (what `parseBeaconMarkdown`
 * returns), for editing. Reading the parser's AST, rather than the Markdown again, means the
 * editor starts from exactly what readers see.
 *
 * Lexical's quotes and list items hold inline content, so blocks inside them become lines (a
 * blank line between paragraphs), and a list inside a list item becomes a nested list. An image
 * block becomes an image node, at the top level: one in a quote or a list item follows the quote
 * or list it was in. A paragraph follows an image that ends the post, to type in.
 */
export function $importBeaconAst(blocks: readonly Block[], options: ImportOptions = {}): void {
  const root = $getRoot();
  root.clear();
  const images = new Images($getEditor().hasNode(ImageNode), options.isPlaceable);
  for (const block of blocks) {
    root.append(...$blockNodes(block, images), ...images.hoisted.splice(0));
  }
  if (root.getChildrenSize() === 0 || $isImageNode(root.getLastChild())) {
    root.append($createParagraphNode());
  }
}

function $blockNodes(block: Block, images: Images): LexicalNode[] {
  switch (block.type) {
    case 'paragraph':
      return [$createParagraphNode().append(...$inlineNodes(block.children, []))];
    case 'heading':
      return [$createHeadingNode(`h${block.level}`).append(...$inlineNodes(block.children, []))];
    case 'quote': {
      const content = $inlineContentOf(block, images);
      // A quote that held only images has nothing left once they follow it.
      return content === null ? [] : [$createQuoteNode().append(...content)];
    }
    case 'list': {
      const list = $listNode(block, images);
      return list === null ? [] : [list];
    }
    case 'code':
      return [
        $createCodeNode(block.lang ?? undefined).append(...$generateNodesFromRawText(block.text))
      ];
    case 'divider':
      return [$createHorizontalRuleNode()];
    case 'image': {
      const node = images.$take(block);
      if (node) return [node];
      // The alt text, as readers without the image see it.
      return block.alt === '' ? [] : [$createParagraphNode().append($createTextNode(block.alt))];
    }
  }
}

/** A list, or null when its items held only images, which follow it. */
function $listNode(block: Extract<Block, {type: 'list'}>, images: Images): ListNode | null {
  const list = $createListNode(block.ordered ? 'number' : 'bullet', block.start ?? 1);
  for (const item of block.items) {
    const listItem = $createListItemNode();
    const nested: ListNode[] = [];
    const kept = item.filter(child => !images.$hoists(child));
    // An item that held only images has nothing left once they follow the list.
    if (item.length > 0 && kept.length === 0) continue;
    for (const child of kept) {
      if (child.type === 'list') {
        const sublist = $listNode(child, images);
        if (sublist) nested.push(sublist);
        continue;
      }
      if (listItem.getChildrenSize() > 0) listItem.append($createLineBreakNode());
      listItem.append(...($inlineContentOf(child, images) ?? []));
    }
    list.append(listItem);
    // Lexical keeps a nested list in a list item of its own, after its parent item.
    for (const sublist of nested) list.append($createListItemNode().append(sublist));
  }
  return list.getChildrenSize() === 0 && block.items.length > 0 ? null : list;
}

/**
 * A block as inline content, for places that hold only inline content. Null for a quote or list
 * that held only images, which follow it at the top level.
 */
function $inlineContentOf(block: Block, images: Images): LexicalNode[] | null {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return $inlineNodes(block.children, []);
    case 'code':
      // Line by line as inline code, so it stays code: nothing in it becomes a hashtag, a
      // mention, a link or formatting.
      return block.text
        .split('\n')
        .flatMap((line, index) => [
          ...(index > 0 ? [$createLineBreakNode()] : []),
          ...(line === '' ? [] : [$text(line, ['code'])])
        ]);
    case 'quote': {
      const kept = block.children.filter(child => !images.$hoists(child));
      if (block.children.length > 0 && kept.length === 0) return null;
      return kept.flatMap((child, index) => [
        ...(index > 0 ? [$createLineBreakNode(), $createLineBreakNode()] : []),
        ...($inlineContentOf(child, images) ?? [])
      ]);
    }
    case 'list': {
      const items = block.items
        .map(item => ({item, kept: item.filter(child => !images.$hoists(child))}))
        .filter(({item, kept}) => item.length === 0 || kept.length > 0);
      if (block.items.length > 0 && items.length === 0) return null;
      return items.flatMap(({kept}, index) => [
        ...(index > 0 ? [$createLineBreakNode()] : []),
        ...kept.flatMap(child => $inlineContentOf(child, images) ?? [])
      ]);
    }
    case 'divider':
      return [];
    case 'image':
      return block.alt === '' ? [] : [$createTextNode(block.alt)];
  }
}

/** Gives `node` each of `formats`, once however deeply they were nested. */
function $withFormats<T extends TextNode>(node: T, formats: readonly TextFormatType[]): T {
  for (const format of new Set(formats)) node.toggleFormat(format);
  return node;
}

function $text(text: string, formats: readonly TextFormatType[]) {
  return $withFormats($createTextNode(text), formats);
}

/** The same address, whatever case its scheme is written in. */
function sameAddress(a: string, b: string): boolean {
  const scheme = /^[a-z][a-z\d+.-]*:/i;
  const lower = (address: string) => address.replace(scheme, prefix => prefix.toLowerCase());
  return lower(a) === lower(b);
}

/**
 * Whether a link is a bare URL the parser found in the text: written on its own, its text reads
 * back as this same link. (The editor finds those itself, and writes them as typed.)
 */
function isBareUrl(link: Extract<Inline, {type: 'link'}>): boolean {
  const [only] = link.children;
  if (link.children.length !== 1 || only?.type !== 'text') return false;
  const [block] = parseBeaconMarkdown(only.text);
  if (block?.type !== 'paragraph' || block.children.length !== 1) return false;
  const [found] = block.children;
  return (
    found?.type === 'link' &&
    sameAddress(found.href, link.href) &&
    found.children.length === 1 &&
    found.children[0]?.type === 'text' &&
    found.children[0].text === only.text
  );
}

/**
 * Text from the AST. A `#` in it that would read as a hashtag was escaped in the source (or the
 * parser would have made it one), so it stays a literal `#`. In a link, where the parser finds no
 * hashtags, text is just text.
 */
function $plainText(text: string, formats: readonly TextFormatType[], inLink: boolean) {
  if (inLink) return [$text(text, formats)];
  const nodes: LexicalNode[] = [];
  let position = 0;
  for (const {index} of hashtagsIn(text)) {
    if (index > position) nodes.push($text(text.slice(position, index), formats));
    nodes.push($withFormats($createLiteralHashNode(), formats));
    position = index + 1;
  }
  if (position < text.length) nodes.push($text(text.slice(position), formats));
  return nodes;
}

function $inlineNodes(
  nodes: readonly Inline[],
  formats: readonly TextFormatType[],
  inLink = false
): LexicalNode[] {
  return nodes.flatMap((node): LexicalNode[] => {
    switch (node.type) {
      case 'text':
        return $plainText(node.text, formats, inLink);
      case 'strong':
        return $inlineNodes(node.children, [...formats, 'bold'], inLink);
      case 'em':
        return $inlineNodes(node.children, [...formats, 'italic'], inLink);
      case 'del':
        return $inlineNodes(node.children, [...formats, 'strikethrough'], inLink);
      case 'code':
        return [$text(node.text, [...formats, 'code'])];
      case 'link':
        return [
          (isBareUrl(node) ? $createAutoLinkNode(node.href) : $createLinkNode(node.href)).append(
            ...$inlineNodes(node.children, formats, true)
          )
        ];
      case 'mention':
        // In code it would be text: the parser never puts a mention there.
        return [
          $withFormats(
            $createMentionNode(node.name, node.userId),
            formats.filter(format => format !== 'code')
          )
        ];
      case 'hashtag':
        return [$text(`#${node.text}`, formats)];
      case 'break':
        return [$createLineBreakNode()];
    }
  });
}
