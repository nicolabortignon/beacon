import type {Block, ImageBlock, Inline} from '@beacon/core';
import {Link} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode} from 'react';
import {VisuallyHidden} from 'react-aria-components';
import {type ExternalHref, hashtagHref, personHref} from '../lib/links';
import {measure} from '../ui/layout' with {type: 'macro'};

// Posts are read a lot, so their text is set for reading: Switzer at body size, with room
// between blocks. Code is Geist Mono at 12px (global.css).
//
// Text blocks (paragraphs, headings, quotes and lists) keep a readable line length, the measure
// (`measure()`, 66ch), wherever the text sits: a post, a comment, a chat message, release notes
// or a moderation case's snapshot. Code blocks and dividers take the whole width.

const blocks = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minWidth: 0,
  font: 'body',
  color: 'body',
  overflowWrap: 'anywhere'
});

const paragraph = style({margin: 0, ...measure()});

// `color` after `font`: each type style sets its own colour, and the later key wins.
// The style macro matches a variant's value against its keys as strings, so levels go by name.
const HEADING_SIZES = {1: 'xl', 2: 'lg', 3: 'md'} as const;

const heading = style<{size: 'xl' | 'lg' | 'md'}>({
  margin: 0,
  ...measure(),
  font: {
    size: {
      xl: 'title-xl',
      lg: 'title-lg',
      md: 'title'
    }
  },
  color: 'heading'
});

const quote = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  margin: 0,
  ...measure(),
  paddingStart: 12,
  borderStartWidth: 4,
  borderStyle: 'solid',
  borderColor: 'gray-300',
  borderTopWidth: 0,
  borderBottomWidth: 0,
  borderEndWidth: 0,
  color: 'gray-800'
});

const list = style<{isOrdered: boolean}>({
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  margin: 0,
  ...measure(),
  paddingStart: 24,
  listStyleType: {default: 'disc', isOrdered: 'decimal'},
  listStylePosition: 'outside'
});

// A list item stays a list item, or it loses its bullet or number; the blocks inside it are spaced
// by a column inside it.
const listItem = style({display: 'list-item'});

const listItemBlocks = style({display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0});

const codeBlock = style({
  margin: 0,
  padding: 12,
  borderRadius: 'default',
  backgroundColor: 'gray-100',
  color: 'gray-900',
  // Long lines wrap, so the block never needs scrolling sideways (which a keyboard can't reach).
  whiteSpace: 'pre-wrap'
});

const inlineCode = style({
  paddingX: 4,
  borderRadius: 'sm',
  backgroundColor: 'gray-100',
  color: 'gray-900'
});

const divider = style({
  width: 'full',
  height: 1,
  margin: 0,
  borderStyle: 'none',
  backgroundColor: 'gray-300'
});

/** Destinations the renderer will link to. Anything else is shown as its text. */
const LINKABLE = /^(?:https?:|mailto:)/i;
const OPENS_NEW_TAB = /^https?:/i;

/** Draws an image block: the post card draws its placed images (see usePostImages). */
export type RenderImage = (block: ImageBlock, key: number) => ReactNode;

/**
 * An image block as text: its alt text in a paragraph, or nothing when it has none. How image
 * blocks read where there's no image to show (comments, chat, the changelog), and for a block whose
 * attachment isn't one of the post's images: as such a post read before images could be placed.
 */
export const renderImageAltText: RenderImage = (block, key) =>
  block.alt === '' ? null : (
    <p key={key} dir="auto" className={paragraph}>
      {block.alt}
    </p>
  );

export interface BeaconMarkdownProps {
  blocks: readonly Block[];
  /** Draws image blocks; without it they read as their alt text (see renderImageAltText). */
  renderImage?: RenderImage;
}

/**
 * Beacon Markdown, rendered from its AST to React elements (never to an HTML string, so nothing
 * a writer types can become markup). Each block sets `dir="auto"`, so right-to-left text reads
 * the right way round. Headings in a post start at level 3: posts sit under a page's level-1
 * heading and its level-2 sections.
 */
export function BeaconMarkdown({blocks: content, renderImage = renderImageAltText}: BeaconMarkdownProps) {
  const renderBlock = (block: Block, index: number) => blockElement(block, index, renderBlock, renderImage);
  return <div className={blocks}>{content.map(renderBlock)}</div>;
}

function blockElement(
  block: Block,
  index: number,
  renderBlock: (block: Block, index: number) => ReactNode,
  renderImage: RenderImage
): ReactNode {
  switch (block.type) {
    case 'paragraph':
      return (
        <p key={index} dir="auto" className={paragraph}>
          {block.children.map(renderInline)}
        </p>
      );
    case 'heading': {
      const Tag = (['h3', 'h4', 'h5'] as const)[block.level - 1] ?? 'h5';
      return (
        <Tag key={index} dir="auto" className={heading({size: HEADING_SIZES[block.level]})}>
          {block.children.map(renderInline)}
        </Tag>
      );
    }
    case 'quote':
      return (
        <blockquote key={index} dir="auto" className={quote}>
          {block.children.map(renderBlock)}
        </blockquote>
      );
    case 'list': {
      const items = block.items.map((item, itemIndex) => (
        <li key={itemIndex} dir="auto" className={listItem}>
          <div className={listItemBlocks}>{item.map(renderBlock)}</div>
        </li>
      ));
      return block.ordered ? (
        <ol key={index} dir="auto" start={block.start ?? undefined} className={list({isOrdered: true})}>
          {items}
        </ol>
      ) : (
        <ul key={index} dir="auto" className={list({isOrdered: false})}>
          {items}
        </ul>
      );
    }
    case 'code':
      return (
        <pre key={index} dir="auto" className={codeBlock} data-lang={block.lang ?? undefined}>
          <code>{block.text}</code>
        </pre>
      );
    case 'divider':
      return <hr key={index} className={divider} />;
    case 'image':
      return renderImage(block, index);
  }
}

function renderInline(node: Inline, index: number): ReactNode {
  switch (node.type) {
    case 'text':
      return node.text;
    case 'strong':
      return <strong key={index}>{node.children.map(renderInline)}</strong>;
    case 'em':
      return <em key={index}>{node.children.map(renderInline)}</em>;
    case 'del':
      return <del key={index}>{node.children.map(renderInline)}</del>;
    case 'code':
      return (
        <code key={index} className={inlineCode}>
          {node.text}
        </code>
      );
    case 'link':
      return <PostLink key={index} href={node.href} content={node.children.map(renderInline)} />;
    case 'mention':
      return (
        <Link key={index} href={personHref(node.userId)}>
          {`@${node.name}`}
        </Link>
      );
    case 'hashtag':
      return (
        <Link key={index} href={hashtagHref(node.tag)}>
          {`#${node.text}`}
        </Link>
      );
    case 'break':
      return <br key={index} />;
  }
}

/**
 * A link a writer added. Links to other sites open in a new tab, without telling that site where
 * the reader came from or giving it a handle on this page.
 */
function PostLink({href, content}: {href: string; content: ReactNode}) {
  if (!LINKABLE.test(href)) return <>{content}</>;
  if (!OPENS_NEW_TAB.test(href)) {
    return <Link href={href as `mailto:${string}`}>{content}</Link>;
  }
  return (
    <Link href={href as ExternalHref} target="_blank" rel="noopener noreferrer">
      {content}
      {/* A span, not VisuallyHidden's default div, which a paragraph can't hold. */}
      <VisuallyHidden elementType="span"> (opens in a new tab)</VisuallyHidden>
    </Link>
  );
}
