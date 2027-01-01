import {CodeNode} from '@lexical/code-core';
import {AutoLinkNode, LinkNode} from '@lexical/link';
import {ListItemNode, ListNode} from '@lexical/list';
import {HorizontalRuleNode} from '@lexical/react/LexicalHorizontalRuleNode';
import {HeadingNode, QuoteNode} from '@lexical/rich-text';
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
