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
 * same text, mentions, hashtags and links.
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
  'a heading as the destination of a later definition in nested quotes, which hides the paragraph after it':
    'A quote holds lines, not quotes.',
  'a heading as the destination of a later definition whose label takes two lines':
    'A quote holds lines, not quotes.',
  'indented code in a new list item right after a paragraph is not an ambiguous indent':
    'A list item holds lines: its code block becomes inline code.'
};

/**
 * Posts the editor still changes, and why: known composer differences, fixed in a follow-up (the
 * editor's autolinking will match the reader's linkify, a node for a URL that's text will write
 * `https\\://`, and `unchanged` will be taken once the editor's transforms have run). Each case
 * fails as expected until then, and fails the suite once it's fixed, so it's moved to the others.
 */
const KNOWN_DIFFERENCES: Readonly<Record<string, string>> = {
  'a URL inside link text is part of that link':
    'The text of a link shown as text, https://x.test/shown, is written as a bare URL, which becomes a link.',
  'a URL whose host URL parsers read differently renders as text':
    'URLs shown as text, such as https://good.test\\@evil.test/, are written as bare URLs, whose start becomes a link.',
  'a link with a user name renders as text':
    'URLs shown as text, such as https://good.com@evil.com/, are written as bare URLs, whose start becomes a link.',
  'a direction mark ends a URL before linkify-it reads what follows':
    'A bare URL that a direction mark ends inside emphasis is written with an escaped colon, so it is text.',
  "an attachment image alone is an image block, which adds nothing to plain text":
    'Until the editor has an image node (Mirfak, task 5), an image block is written as its alt text.',
  "an image block's scheme and ID are matched case-insensitively, the ID reported in lowercase":
    'Until the editor has an image node (Mirfak, task 5), an image block is written as its alt text.',
  "a paragraph splits around an image block on a line of its own":
    'Until the editor has an image node (Mirfak, task 5), an image block is written as its alt text.',
  "image blocks on consecutive lines, with whitespace around them":
    'Until the editor has an image node (Mirfak, task 5), an image block is written as its alt text.',
  "a part that a split leaves with only whitespace goes":
    'Until the editor has an image node (Mirfak, task 5), an image block is written as its alt text.',
  "image blocks in a quote and in a list item":
    'Until the editor has an image node (Mirfak, task 5), an image block is written as its alt text.',
  "a reference image can be an image block":
    'Until the editor has an image node (Mirfak, task 5), an image block is written as its alt text.',
  "an image block's alt text: empty, or plain text from formatting, code and a line break":
    'Until the editor has an image node (Mirfak, task 5), an image block is written as its alt text.',
  "an image block's alt text is trimmed and holds no hashtags, mentions or links":
    'Until the editor has an image node (Mirfak, task 5), an image block is written as its alt text.'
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
  const {mentions, hashtags, links, plainText} = extractBeaconMarkdown(source);
  return {mentions, hashtags, links, plainText: plainText.replace(/\s+/g, ' ')};
}

describe.each(beaconMarkdownFixtures)('the composer: $name', fixture => {
  const known = KNOWN_DIFFERENCES[fixture.name];
  if (known !== undefined) {
    it.fails(`writes the post back as Markdown that reads the same (known difference: ${known})`, () => {
      expect(parseBeaconMarkdown(throughTheEditor(fixture.ast))).toStrictEqual(fixture.ast);
    });
    return;
  }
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

it('names only fixtures that exist among those the editor holds loosely or changes', () => {
  const names = new Set(beaconMarkdownFixtures.map(fixture => fixture.name));
  expect(
    [...Object.keys(HELD_LOOSELY), ...Object.keys(KNOWN_DIFFERENCES)].filter(name => !names.has(name))
  ).toEqual([]);
});
