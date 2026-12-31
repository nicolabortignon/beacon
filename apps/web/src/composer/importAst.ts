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
  type TextFormatType
} from 'lexical';
import type {Block, Inline} from '../lib/markdown';
import {$createLiteralHashNode} from './LiteralHashNode';
import {HASHTAG} from './markdown';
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
      return $generateNodesFromRawText(block.text);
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
  }
}

function $text(text: string, formats: readonly TextFormatType[]) {
  const node = $createTextNode(text);
  for (const format of formats) node.toggleFormat(format);
  return node;
}

/**
 * Text from the AST. A `#` in it that would read as a hashtag was escaped in the source (or the
 * parser would have made it one), so it stays a literal `#`.
 */
function $plainText(text: string, formats: readonly TextFormatType[]): LexicalNode[] {
  const nodes: LexicalNode[] = [];
  let position = 0;
  for (const match of text.matchAll(HASHTAG)) {
    if (match.index > position) nodes.push($text(text.slice(position, match.index), formats));
    const hash = $createLiteralHashNode();
    for (const format of formats) hash.toggleFormat(format);
    nodes.push(hash);
    position = match.index + 1;
  }
  if (position < text.length) nodes.push($text(text.slice(position), formats));
  return nodes;
}

function $inlineNodes(nodes: readonly Inline[], formats: readonly TextFormatType[]): LexicalNode[] {
  return nodes.flatMap((node): LexicalNode[] => {
    switch (node.type) {
      case 'text':
        return $plainText(node.text, formats);
      case 'strong':
        return $inlineNodes(node.children, [...formats, 'bold']);
      case 'em':
        return $inlineNodes(node.children, [...formats, 'italic']);
      case 'del':
        return $inlineNodes(node.children, [...formats, 'strikethrough']);
      case 'code':
        return [$text(node.text, [...formats, 'code'])];
      case 'link': {
        const [only] = node.children;
        // A bare http(s) URL the parser linked: the editor finds those itself. (A mailto link
        // stays explicit.)
        if (
          node.children.length === 1 &&
          only?.type === 'text' &&
          only.text === node.href &&
          /^https?:/i.test(node.href)
        ) {
          return [$createAutoLinkNode(node.href).append($text(only.text, formats))];
        }
        return [$createLinkNode(node.href).append(...$inlineNodes(node.children, formats))];
      }
      case 'mention':
        return [$createMentionNode(node.name, node.userId)];
      case 'hashtag':
        return [$text(`#${node.text}`, formats)];
      case 'break':
        return [$createLineBreakNode()];
    }
  });
}
