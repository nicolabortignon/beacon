import {CodeNode} from '@lexical/code-core';
import {AutoLinkNode, LinkNode} from '@lexical/link';
import {ListItemNode, ListNode} from '@lexical/list';
import {HorizontalRuleNode} from '@lexical/react/LexicalHorizontalRuleNode';
import {HeadingNode, QuoteNode} from '@lexical/rich-text';
import {ImageNode} from './images/ImageNode';
import {LiteralHashNode} from './LiteralHashNode';
import {MentionNode} from './MentionNode';

/** The nodes the composer's editor holds: what Beacon Markdown can say, and no more. */
export const COMPOSER_NODES = [
  HeadingNode,
  QuoteNode,
  ListNode,
  ListItemNode,
  LinkNode,
  AutoLinkNode,
  CodeNode,
  HorizontalRuleNode,
  MentionNode,
  LiteralHashNode
];

/**
 * The nodes a post's editor holds: the composer's, and images placed in the text. Comments can't
 * place images, so the comment editor keeps to COMPOSER_NODES, and an image block opened there
 * reads as its alt text (see importAst.ts).
 */
export const POST_COMPOSER_NODES = [...COMPOSER_NODES, ImageNode];
