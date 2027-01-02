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
  $getRoot,
  type LexicalNode,
  type TextFormatType,
  type TextNode
} from 'lexical';
import {$createLiteralHashNode} from './LiteralHashNode';
import {hashtagsIn} from './markdown';
import {$createMentionNode} from './MentionNode';

/**
 * Builds the editor's content from a post's Beacon Markdown AST (what `parseBeaconMarkdown`
 * returns), for editing. Reading the parser's AST, rather than the Markdown again, means the
 * editor starts from exactly what readers see.
 *
 * Lexical's quotes and list items hold inline content, so blocks inside them become lines (a
 * blank line between paragraphs), and a list inside a list item becomes a nested list.
 */
export function $importBeaconAst(blocks: readonly Block[]): void {
  const root = $getRoot();
  root.clear();
  for (const block of blocks) root.append(...$blockNodes(block));
  if (root.getChildrenSize() === 0) root.append($createParagraphNode());
}

function $blockNodes(block: Block): LexicalNode[] {
  switch (block.type) {
    case 'paragraph':
      return [$createParagraphNode().append(...$inlineNodes(block.children, []))];
    case 'heading':
      return [$createHeadingNode(`h${block.level}`).append(...$inlineNodes(block.children, []))];
    case 'quote': {
      const quote = $createQuoteNode();
      block.children.forEach((child, index) => {
        if (index > 0) quote.append($createLineBreakNode(), $createLineBreakNode());
        quote.append(...$inlineContentOf(child));
      });
      return [quote];
    }
    case 'list':
      return [$listNode(block)];
    case 'code':
      return [
        $createCodeNode(block.lang ?? undefined).append(...$generateNodesFromRawText(block.text))
      ];
    case 'divider':
      return [$createHorizontalRuleNode()];
    case 'image':
      // Until the editor has an image node: the alt text, as readers without the image see it.
      return block.alt === '' ? [] : [$createParagraphNode().append($createTextNode(block.alt))];
  }
}

function $listNode(block: Extract<Block, {type: 'list'}>): ListNode {
  const list = $createListNode(block.ordered ? 'number' : 'bullet', block.start ?? 1);
  for (const item of block.items) {
    const listItem = $createListItemNode();
    const nested: ListNode[] = [];
    for (const child of item) {
      if (child.type === 'list') {
        nested.push($listNode(child));
        continue;
      }
      if (listItem.getChildrenSize() > 0) listItem.append($createLineBreakNode());
      listItem.append(...$inlineContentOf(child));
    }
    list.append(listItem);
    // Lexical keeps a nested list in a list item of its own, after its parent item.
    for (const sublist of nested) list.append($createListItemNode().append(sublist));
  }
  return list;
}

/** A block as inline content, for places that hold only inline content. */
function $inlineContentOf(block: Block): LexicalNode[] {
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
    case 'quote':
      return block.children.flatMap((child, index) => [
        ...(index > 0 ? [$createLineBreakNode(), $createLineBreakNode()] : []),
        ...$inlineContentOf(child)
      ]);
    case 'list':
      return block.items.flatMap((item, index) => [
        ...(index > 0 ? [$createLineBreakNode()] : []),
        ...item.flatMap($inlineContentOf)
      ]);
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
