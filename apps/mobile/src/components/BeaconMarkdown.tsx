// A post body: the Beacon Markdown AST drawn with native views and text. Each paragraph and heading
// is one Text, with a nested Text for each styled run, link, mention and hashtag (the runs come from
// lib/markdown/renderModel.ts). No HTML, no WebView, no network: an image block (Mirfak) is drawn by
// the caller's `renderImage` (the post card's placed images), and otherwise shows its alt text.

import type { Block, ImageBlock, Inline } from '@beacon/core';
import type { TypeStyleName } from '@beacon/tokens';
import { Text, useTheme, type Theme } from '@beacon/ui-native';
import { Fragment, memo, type ReactNode } from 'react';
import { ScrollView, Text as NativeText, View, type StyleProp, type TextStyle } from 'react-native';
import { codeBlockText, flattenInlines, headingVariant, isIndented, listMarker, type InlineRun, type TextMarks, type TextRun } from '@/lib/markdown/renderModel';

export interface BeaconMarkdownProps {
  blocks: readonly Block[];
  /** A link was pressed; `href` is always http, https or mailto. The post card opens the system browser. */
  onPressLink: (href: string) => void;
  /** A mention was pressed; the post card opens `people/[id]`. */
  onPressMention: (userId: string, name: string) => void;
  /** A hashtag was pressed, with its normalised tag; the post card opens `hashtags/[tag]`. */
  onPressHashtag: (tag: string) => void;
  /**
   * Draws an image block, wherever it stands (quotes and list items too); the post card draws the
   * post's placed images. Without it (comments, chat, which can't place images), an image block
   * shows as `ImageAltText`. The element it returns needs `key`.
   */
  renderImage?: (block: ImageBlock, key: number) => ReactNode;
}

interface RenderContext {
  readonly theme: Theme;
  readonly handlers: Pick<BeaconMarkdownProps, 'onPressLink' | 'onPressMention' | 'onPressHashtag'>;
  readonly renderImage: BeaconMarkdownProps['renderImage'];
}

/** Each block takes its direction from its first strong character, like `dir="auto"` on the web. */
const AUTO_DIRECTION: TextStyle = { writingDirection: 'auto' };
const ITALIC: TextStyle = { fontStyle: 'italic' };
const UNDERLINED: TextStyle = { textDecorationLine: 'underline' };
const STRUCK: TextStyle = { textDecorationLine: 'line-through' };
/** Nested text replaces its parent's decoration, so struck-through link text repeats the underline. */
const STRUCK_IN_LINK: TextStyle = { textDecorationLine: 'underline line-through' };
const TABULAR_NUMBERS: TextStyle = { fontVariant: ['tabular-nums'] };

/** Renders a post body. Keep `blocks` and the handlers stable (memoised) so posts don't re-render needlessly. */
export const BeaconMarkdown = memo(function BeaconMarkdown({ blocks, onPressLink, onPressMention, onPressHashtag, renderImage }: BeaconMarkdownProps) {
  const theme = useTheme();
  return renderBlocks(blocks, 0, { theme, handlers: { onPressLink, onPressMention, onPressHashtag }, renderImage });
});

/**
 * An image block shown as its alt text, in a paragraph of its own, as a post showed the syntax before
 * Mirfak; nothing when it has none. Used where images can't be placed, and by a `renderImage` for a
 * block that doesn't place one of the post's images (an old post, or an ID that isn't its image).
 */
export function ImageAltText({ block }: { block: ImageBlock }) {
  // The parser gives the alt text as plain text, trimmed.
  return block.alt === '' ? null : <Text style={AUTO_DIRECTION}>{block.alt}</Text>;
}

/** Blocks stacked with a gap. `depth` counts the quotes and lists around them. */
function renderBlocks(blocks: readonly Block[], depth: number, context: RenderContext, gap: number = context.theme.spacing[200]): ReactNode {
  return <View style={{ gap }}>{blocks.map((block, index) => renderBlock(block, index, depth, context))}</View>;
}

/** One block. `lead` starts a paragraph or heading: the list marker, when a list is too deep to indent. */
function renderBlock(block: Block, key: number, depth: number, context: RenderContext, lead?: string): ReactNode {
  const { colors, spacing, borderWidth, cornerRadius } = context.theme;
  switch (block.type) {
    case 'paragraph':
      return (
        <Text key={key} style={AUTO_DIRECTION}>
          {lead}
          {renderInlines(block.children, 'bodySm', context)}
        </Text>
      );
    case 'heading': {
      const variant = headingVariant(block.level);
      return (
        <Text key={key} variant={variant} accessibilityRole="header" style={AUTO_DIRECTION}>
          {lead}
          {renderInlines(block.children, variant, context)}
        </Text>
      );
    }
    case 'quote':
      return isIndented(depth) ? (
        <View key={key} style={{ borderStartWidth: borderWidth[400], borderStartColor: colors.gray[300], paddingStart: spacing[200] }}>
          {renderBlocks(block.children, depth + 1, context)}
        </View>
      ) : (
        <Fragment key={key}>{renderBlocks(block.children, depth + 1, context)}</Fragment>
      );
    case 'list':
      return renderList(block, key, depth, context);
    case 'code':
      return (
        <ScrollView
          key={key}
          horizontal
          style={{ backgroundColor: colors.gray[100], borderRadius: cornerRadius.medium }}
          contentContainerStyle={{ padding: spacing[200] }}
        >
          <Text variant="code" selectable style={AUTO_DIRECTION}>
            {codeBlockText(block.text)}
          </Text>
        </ScrollView>
      );
    case 'divider':
      return <View key={key} style={{ height: borderWidth[100], backgroundColor: colors.gray[300] }} />;
    case 'image':
      return context.renderImage !== undefined ? context.renderImage(block, key) : <ImageAltText key={key} block={block} />;
    default:
      // A block type this version doesn't know: skip it rather than fail the whole post.
      return null;
  }
}

function renderList(block: Extract<Block, { type: 'list' }>, key: number, depth: number, context: RenderContext): ReactNode {
  const { spacing, type } = context.theme;
  const markers = block.items.map((_, index) => listMarker(block.ordered, block.start, index));
  if (!isIndented(depth)) {
    return (
      <View key={key} style={{ gap: spacing[100] }}>
        {block.items.map((item, index) => renderFlushItem(item, markers[index], index, depth + 1, context))}
      </View>
    );
  }
  // The marker column fits the longest marker (about 0.6em a character), so the items line up.
  const longest = markers.reduce((length, marker) => Math.max(length, marker.length), 1);
  const markerWidth = Math.ceil(longest * type.bodySm.fontSize * 0.6);
  return (
    <View key={key} style={{ gap: spacing[100] }}>
      {block.items.map((item, index) => (
        <View key={index} style={{ flexDirection: 'row', gap: spacing[100] }}>
          <View style={{ minWidth: markerWidth, alignItems: 'flex-end' }}>
            <Text style={TABULAR_NUMBERS}>{markers[index]}</Text>
          </View>
          <View style={{ flex: 1 }}>{renderBlocks(item, depth + 1, context, spacing[100])}</View>
        </View>
      ))}
    </View>
  );
}

/** A list item too deep to indent: its marker leads its first line instead of sitting in a column. */
function renderFlushItem(item: readonly Block[], marker: string, key: number, depth: number, context: RenderContext): ReactNode {
  const [first, ...rest] = item;
  const leads = first?.type === 'paragraph' || first?.type === 'heading';
  return (
    <View key={key} style={{ gap: context.theme.spacing[100] }}>
      {leads ? renderBlock(first, 0, depth, context, `${marker} `) : <Text>{marker}</Text>}
      {(leads ? rest : item).map((block, index) => renderBlock(block, index + 1, depth, context))}
    </View>
  );
}

function renderInlines(inlines: readonly Inline[], variant: TypeStyleName, context: RenderContext): ReactNode[] {
  return flattenInlines(inlines).map((run, index) => renderRun(run, index, variant, context));
}

function renderRun(run: InlineRun, key: number, variant: TypeStyleName, { theme, handlers }: RenderContext): ReactNode {
  const accent = { color: theme.colors.accentContent };
  switch (run.kind) {
    case 'text':
      return renderText(run, key, variant, theme, false);
    case 'link':
      // Underlined as well as coloured, so links don't rely on colour alone (WCAG 1.4.1).
      return (
        <NativeText
          key={key}
          accessibilityRole="link"
          accessibilityLabel={run.label}
          onPress={() => handlers.onPressLink(run.href)}
          style={[UNDERLINED, accent]}
        >
          {run.children.map((child, index) => renderText(child, index, variant, theme, true))}
        </NativeText>
      );
    // Mentions and hashtags aren't underlined: their @ and # are the cue besides colour.
    case 'mention':
      return (
        <NativeText
          key={key}
          accessibilityRole="link"
          accessibilityLabel={run.text}
          onPress={() => handlers.onPressMention(run.userId, run.name)}
          style={[markStyle(run, variant, theme, false), accent]}
        >
          {run.text}
        </NativeText>
      );
    case 'hashtag':
      return (
        <NativeText
          key={key}
          accessibilityRole="link"
          accessibilityLabel={run.text}
          onPress={() => handlers.onPressHashtag(run.tag)}
          style={[markStyle(run, variant, theme, false), accent]}
        >
          {run.text}
        </NativeText>
      );
  }
}

/** Plain text stays a string inside its parent; styled text gets a nested Text. */
function renderText(run: TextRun, key: number, variant: TypeStyleName, theme: Theme, inLink: boolean): ReactNode {
  if (!run.strong && !run.em && !run.del && !run.code) return run.text;
  return (
    <NativeText key={key} style={markStyle(run, variant, theme, inLink)}>
      {run.text}
    </NativeText>
  );
}

/**
 * The style for text with these marks in a block set in `variant`. Nested text inherits the rest
 * (font, size, line height, colour, a link's underline) from its parent.
 */
function markStyle(marks: TextMarks, variant: TypeStyleName, theme: Theme, inLink: boolean): StyleProp<TextStyle> {
  const block = theme.type[variant];
  return [
    marks.code && [
      // Geist Mono 12px, which is bundled in Regular and Medium only: strong code uses Medium, like
      // `metaStrong`, so it stays in Geist Mono. The block's line height keeps lines evenly spaced.
      theme.textStyle('code', marks.strong ? 500 : 400),
      { lineHeight: block.lineHeight },
      // Inside a link the code keeps the link colour, without the grey, which would drop below 4.5:1.
      !inLink && { color: theme.colors.codeText, backgroundColor: theme.colors.gray[100] },
    ],
    // Bold, but never lighter than the block itself: headings are already ExtraBold.
    marks.strong && !marks.code && theme.textStyle(variant, block.fontWeight > 700 ? block.fontWeight : 700),
    marks.em && ITALIC,
    marks.del && (inLink ? STRUCK_IN_LINK : STRUCK),
  ];
}
