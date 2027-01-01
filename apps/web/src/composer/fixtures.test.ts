import {type Block, extractBeaconMarkdown, parseBeaconMarkdown} from '@beacon/core';
import {createEditor} from 'lexical';
import {describe, expect, it} from 'vitest';
import {beaconMarkdownFixtures} from '../test/beaconMarkdownFixtures';
import {$importBeaconAst} from './importAst';
import {$exportBody} from './markdown';
import {COMPOSER_NODES} from './nodes';

// Every case of the shared fixtures, opened for editing and saved untouched, reads back as the
// same tree: editing a post changes only what the writer changes.

/**
 * Posts the editor can't hold exactly, and why. For these, what readers see stays the same: the
 * same text, mentions and hashtags.
 */
const HELD_LOOSELY: Readonly<Record<string, string>> = {
  'formatting nested more than 64 deep adds no structure, so text joins the level above':
    'The editor has one level of each format.',
  'bullet list': 'Lists of one kind that follow each other are one list in the editor.',
  'nested lists and loose items': 'A list item holds lines, not paragraphs.',
  'nested quotes with a list': 'A quote holds lines, not blocks.',
  'empty mention names are not mentions': 'Spaces at the end of a post are trimmed.',
  'a URL ending in asterisks leaves them out':
    'Formatting that runs on into a link is written on each side of it.',
  'a URL inside link text is part of that link':
    'A link readers can’t follow keeps only its text, and a URL in that text becomes a link.',
  'a non-breaking space alone is trimmed': 'A post of spaces alone is empty.',
  // Too deep to send: what's past the limit is hidden from readers, and the editor flattens the
  // quotes, so the rest reads the same.
  'blocks nested 20 deep are dropped': 'A quote holds lines, not quotes.',
  'lists and list items count towards the nesting limit': 'A quote holds lines, not quotes.',
  'closing fences followed by a tab in a quote and a list item':
    'A quote or list item holds lines: its code block becomes inline code.',
  // Tabs after quote markers (expanded to tab stops of 4) nest quotes and lists, and make code.
  'tabs after a quote marker expand to tab stops of 4, so these list markers are code':
    'A quote holds lines, not lists or quotes: its code becomes inline code.',
  'tabs after quote markers at several columns':
    'A quote holds lines, not quotes: its code becomes inline code.',
  'tabs indent code in a nested quote':
    'A quote holds lines, not quotes: its code becomes inline code.',
  'tabs in a list prefix without a quote marker stay tabs':
    'A list item holds lines: its code block becomes inline code.',
  'URLs and HTML after tabs that expand keep their places': 'A quote holds lines, not quotes.',
  // Ambiguous indents: the server refuses these posts, so none is ever edited. Saved from the
  // editor, the line markdown-it shows as code is written as a fenced code block, which isn't
  // ambiguous.
  'an indented list marker after a paragraph in nested quotes, before a link definition':
    'A quote holds lines, not quotes.',
  'an indented list marker after a paragraph in nested quotes, before lists that nest too deep':
    'A quote holds lines, not quotes or lists.',
  'an indented ordered list marker after a paragraph in nested quotes, before a link definition':
    'A quote holds lines, not quotes.',
  'an indented heading after a paragraph in nested quotes': 'A quote holds lines, not quotes.',
  'indented code in a new list item right after a paragraph is not an ambiguous indent':
    'A list item holds lines: its code block becomes inline code.'
};

/** Opens a post's tree in the editor, as editing does, and writes it out again untouched. */
function throughTheEditor(blocks: Block[]): string {
  const editor = createEditor({
    namespace: 'test',
    nodes: COMPOSER_NODES,
    onError: error => {
      throw error;
    }
  });
  editor.update(() => $importBeaconAst(blocks), {discrete: true});
  return editor.getEditorState().read(() => $exportBody());
}

/** What a reader sees, without regard to how it's spaced or broken into lines. */
function seen(source: string) {
  const {mentions, hashtags, plainText} = extractBeaconMarkdown(source);
  return {mentions, hashtags, plainText: plainText.replace(/\s+/g, ' ')};
}

describe.each(beaconMarkdownFixtures)('the composer: $name', fixture => {
  const reason = HELD_LOOSELY[fixture.name];
  if (reason === undefined) {
    it('writes the post back as Markdown that reads the same', () => {
      expect(parseBeaconMarkdown(throughTheEditor(fixture.ast))).toStrictEqual(fixture.ast);
    });
  } else {
    it(`shows readers the same post (${reason})`, () => {
      expect(seen(throughTheEditor(fixture.ast))).toEqual(seen(fixture.input));
    });
  }
});

it('names only fixtures that exist among those the editor holds loosely', () => {
  const names = new Set(beaconMarkdownFixtures.map(fixture => fixture.name));
  expect(Object.keys(HELD_LOOSELY).filter(name => !names.has(name))).toEqual([]);
});
