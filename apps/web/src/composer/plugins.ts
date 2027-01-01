import {$isAutoLinkNode, LinkNode} from '@lexical/link';
import {useLexicalComposerContext} from '@lexical/react/LexicalComposerContext';
import {$createHeadingNode, HeadingNode} from '@lexical/rich-text';
import {
  COMMAND_PRIORITY_CRITICAL,
  FORMAT_TEXT_COMMAND,
  mergeRegister,
  type TextFormatType,
  TextNode
} from 'lexical';
import {useEffect} from 'react';
import {isAllowedUrl} from './Toolbar';

// Editor plugins the post composer (Composer.tsx) and the comment editor share.

/** Bare URLs become links as they're typed, the way readers will see them. */
export const URL_MATCHERS = [
  (text: string) => {
    const match = /\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/i.exec(text);
    return match
      ? {index: match.index, length: match[0].length, text: match[0], url: match[0]}
      : null;
  }
];

/**
 * Keeps only links Beacon renders (http, https and mailto), however they arrive: typed as
 * Markdown, pasted, or in a post being edited. Any other link gives way to its text.
 */
export function SafeLinksPlugin() {
  const [editor] = useLexicalComposerContext();
  useEffect(
    () =>
      editor.registerNodeTransform(LinkNode, link => {
        if ($isAutoLinkNode(link) || isAllowedUrl(link.getURL())) return;
        for (const child of link.getChildren()) link.insertBefore(child);
        link.remove();
      }),
    [editor]
  );
  return null;
}

/** The text formats Beacon Markdown can write. */
const WRITABLE_FORMATS: ReadonlySet<TextFormatType> = new Set([
  'bold',
  'italic',
  'strikethrough',
  'code'
]);
const OTHER_FORMATS: readonly TextFormatType[] = [
  'underline',
  'highlight',
  'subscript',
  'superscript',
  'lowercase',
  'uppercase',
  'capitalize'
];

/**
 * Keeps the editor to what a post can hold, so it never shows what won't be posted: Control+U
 * and the like do nothing, pasted underline, highlight, subscript and superscript go, and pasted
 * headings below level 3 become level 3.
 */
export function FormatGuardPlugin() {
  const [editor] = useLexicalComposerContext();
  useEffect(
    () =>
      mergeRegister(
        editor.registerCommand(
          FORMAT_TEXT_COMMAND,
          format => !WRITABLE_FORMATS.has(format),
          COMMAND_PRIORITY_CRITICAL
        ),
        editor.registerNodeTransform(TextNode, node => {
          for (const format of OTHER_FORMATS) {
            if (node.hasFormat(format)) node.toggleFormat(format);
          }
        }),
        editor.registerNodeTransform(HeadingNode, heading => {
          if (['h4', 'h5', 'h6'].includes(heading.getTag())) {
            heading.replace($createHeadingNode('h3'), true);
          }
        })
      ),
    [editor]
  );
  return null;
}
