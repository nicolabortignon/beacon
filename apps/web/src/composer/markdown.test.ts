import {type Block, extractBeaconMarkdown, parseBeaconMarkdown} from '@beacon/core';
import {$createCodeNode} from '@lexical/code-core';
import {$createAutoLinkNode, $createLinkNode} from '@lexical/link';
import {$createListItemNode, $createListNode} from '@lexical/list';
import {$createHorizontalRuleNode} from '@lexical/react/LexicalHorizontalRuleNode';
import {$createHeadingNode, $createQuoteNode} from '@lexical/rich-text';
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $generateNodesFromRawText,
  $getRoot,
  createEditor,
  type LexicalNode,
  type TextFormatType
} from 'lexical';
import {describe, expect, it} from 'vitest';
import {$importBeaconAst} from './importAst';
import {$countMentionsAndHashtags, $exportBody, escapeLineStarts} from './markdown';
import {$createMentionNode} from './MentionNode';
import {COMPOSER_NODES} from './nodes';

/** Loads a post into the editor as the composer does for editing: through the parser's AST. */
function $importBody(body: string) {
  $importBeaconAst(parseBeaconMarkdown(body));
}

const THEO = '0190a5d2-0000-7000-8000-000000000003';

function newEditor() {
  return createEditor({
    namespace: 'test',
    nodes: COMPOSER_NODES,
    onError: error => {
      throw error;
    }
  });
}

/** The Markdown the composer writes for the content `build` creates. */
function exported(build: () => void): string {
  const editor = newEditor();
  editor.update(build, {discrete: true});
  return editor.getEditorState().read(() => $exportBody());
}

/** Paragraphs, each with the nodes one of `contents` creates (inside the editor's update). */
function paragraphs(...contents: Array<() => LexicalNode[]>) {
  return () => {
    for (const content of contents) {
      $getRoot().append($createParagraphNode().append(...content()));
    }
  };
}

function text(value: string, ...formats: TextFormatType[]) {
  const node = $createTextNode(value);
  for (const format of formats) node.toggleFormat(format);
  return node;
}

describe('composer Markdown', () => {
  it('writes bold, italic, strikethrough and inline code', () => {
    expect(
      exported(() =>
        paragraphs(() => [
          text('bold', 'bold'),
          text(' '),
          text('italic', 'italic'),
          text(' '),
          text('gone', 'strikethrough'),
          text(' '),
          text('npm test', 'code')
        ])()
      )
    ).toBe('**bold** *italic* ~~gone~~ `npm test`');
  });

  it('escapes Markdown syntax typed as text', () => {
    expect(exported(paragraphs(() => [text('2 * 3, a_b, [x](y), <b> & ~x~ `c` \\')]))).toBe(
      '2 \\* 3, a\\_b, \\[x\\](y), \\<b> \\& \\~x\\~ \\`c\\` \\\\'
    );
  });

  it('writes hashtags, and the bare URLs the editor holds as links, as typed', () => {
    const url = 'https://wiki.example/Release_notes_2';
    expect(
      exported(
        paragraphs(() => [
          text('#release_notes, see '),
          $createAutoLinkNode(url).append(text(url))
        ])
      )
    ).toBe(`#release_notes, see ${url}`);
  });

  it('writes hashtags and the bare URLs of links in formatted text as typed too', () => {
    const url = 'https://wiki.example/Release_notes_2';
    expect(
      exported(
        paragraphs(() => [
          $createAutoLinkNode(url).append(text(url, 'bold')),
          text(' and '),
          text('#release_notes', 'italic'),
          text(' but '),
          text('snake_case', 'bold')
        ])
      )
    ).toBe(`**${url}** and *#release_notes* but **snake\\_case**`);
  });

  it('escapes the colon of a URL that is text, formatted or not, so it stays text', () => {
    const body = exported(
      paragraphs(() => [
        text('see https://x.test/a_b and #tag:'),
        text('HTTP://y.test', 'bold'),
        text(' or #https://z.test')
      ])
    );
    expect(body).toBe(
      'see https\\://x.test/a\\_b and #tag:**HTTP\\://y.test** or #https\\://z.test'
    );
    expect(extractBeaconMarkdown(body).links).toEqual([]);
  });

  it('escapes what only looks like a hashtag', () => {
    expect(exported(paragraphs(() => [text('page#top_x C#_y')]))).toBe('page#top\\_x C#\\_y');
  });

  it('writes mentions as @[Name](user:id), escaping brackets in the name', () => {
    expect(
      exported(
        paragraphs(() => [
          text('Thanks '),
          $createMentionNode('Theo Mensah', THEO.toUpperCase()),
          text(' and '),
          $createMentionNode('Sam [Ops]', THEO)
        ])
      )
    ).toBe(`Thanks @[Theo Mensah](user:${THEO}) and @[Sam \\[Ops\\]](user:${THEO})`);
  });

  it('keeps lines typed as text from starting blocks', () => {
    const lines = ['# not a heading', '- not a list', '1. not a list', '> not a quote', '---'];
    expect(
      exported(
        paragraphs(() =>
          lines.flatMap((line, index) =>
            index === 0 ? [text(line)] : [$createLineBreakNode(), text(line)]
          )
        )
      )
    ).toBe('\\# not a heading\n\\- not a list\n1\\. not a list\n\\> not a quote\n\\---');
  });

  it('keeps a line starting with any kind of space from becoming a heading', () => {
    expect(exported(paragraphs(() => [text('\u00a0# Not a heading')]))).toBe(
      '\\# Not a heading'
    );
  });

  it('writes line breaks as single newlines and paragraphs with a blank line between', () => {
    expect(
      exported(
        paragraphs(
          () => [text('First line'), $createLineBreakNode(), text('second line')],
          () => [text('Next paragraph')]
        )
      )
    ).toBe('First line\nsecond line\n\nNext paragraph');
  });

  it('writes headings up to level 3, keeping a trailing # as text', () => {
    expect(
      exported(() => {
        $getRoot().append(
          $createHeadingNode('h2').append(text('Plan')),
          $createHeadingNode('h3').append(text('Issue #'))
        );
      })
    ).toBe('## Plan\n\n### Issue \\#');
  });

  it('writes bulleted, numbered and nested lists', () => {
    expect(
      exported(() => {
        const nested = $createListNode('bullet').append(
          $createListItemNode().append(text('Nested'))
        );
        $getRoot().append(
          $createListNode('number', 3).append(
            $createListItemNode().append(text('Third')),
            $createListItemNode().append(text('Fourth')),
            $createListItemNode().append(nested)
          )
        );
      })
    ).toBe('3. Third\n4. Fourth\n    - Nested');
  });

  it('writes quotes line by line', () => {
    expect(
      exported(() => {
        $getRoot().append(
          $createQuoteNode().append(text('Quoted'), $createLineBreakNode(), text('- still quoted'))
        );
      })
    ).toBe('> Quoted\n> \\- still quoted');
  });

  it('writes code blocks verbatim, with a fence longer than any inside', () => {
    expect(
      exported(() => {
        $getRoot().append(
          $createCodeNode('ts').append(...$generateNodesFromRawText('const a = `*not* #tag`;\n```'))
        );
      })
    ).toBe('````ts\nconst a = `*not* #tag`;\n```\n````');
  });

  it('writes links, dividers and the links the editor found in the text', () => {
    expect(
      exported(() => {
        $getRoot().append(
          $createParagraphNode().append(
            $createLinkNode('https://docs.example/guide').append(text('the guide')),
            text(' or '),
            $createAutoLinkNode('https://docs.example/a_b').append(text('https://docs.example/a_b'))
          ),
          $createHorizontalRuleNode()
        );
      })
    ).toBe('[the guide](https://docs.example/guide) or https://docs.example/a_b\n\n---');
  });

  it('trims, and drops control characters the server would refuse', () => {
    expect(exported(paragraphs(() => [text('  hello\u0007 world  ')]))).toBe('hello world');
    // C1 controls and DEL too: next line (U+0085) at the end, and others inside.
    expect(exported(paragraphs(() => [text('a\u0080b\u009fc\u007fd\u0085')]))).toBe('abcd');
  });

  it('counts distinct people mentioned and distinct hashtags, outside code', () => {
    const editor = newEditor();
    editor.update(
      paragraphs(() => [
        $createMentionNode('Theo', THEO),
        text(' #Launch #launch #café '),
        $createMentionNode('Theo', THEO),
        text(' #not_counted', 'code')
      ]),
      {discrete: true}
    );

    expect(editor.getEditorState().read(() => $countMentionsAndHashtags())).toEqual({
      mentions: 1,
      hashtags: 2
    });
  });

  it('reads a mention back from Markdown when editing', () => {
    const editor = newEditor();
    editor.update(() => $importBody(`Hi @[Theo \\[Ops\\]](user:${THEO}), **thanks**`), {
      discrete: true
    });

    expect(editor.getEditorState().read(() => $exportBody())).toBe(
      `Hi @[Theo \\[Ops\\]](user:${THEO}), **thanks**`
    );
  });
});

describe('editing a post’s Markdown', () => {
  /** The Markdown the composer writes for `body` opened for editing and left as it is. */
  function edited(body: string): string {
    const editor = newEditor();
    editor.update(() => $importBody(body), {discrete: true});
    return editor.getEditorState().read(() => $exportBody());
  }

  it('keeps formatting nested in formatting of the same kind', () => {
    expect(edited('**all **of** it** and *every *single* word*')).toBe(
      '**all of it** and *every single word*'
    );
  });

  it.each([
    ['Example: https\\://example.com (not a link)', 'Example: https\\://example.com (not a link)'],
    ['[https://x.test/shown](javascript:x)', 'https\\://x.test/shown'],
    ['Old site: [https://old.example](/archive)', 'Old site: https\\://old.example'],
    ['https:\\//example.com', 'https\\://example.com']
  ])('keeps a URL that readers see as text as text: %s', (body, written) => {
    expect(edited(body)).toBe(written);
    const before = extractBeaconMarkdown(body);
    const after = extractBeaconMarkdown(written);
    expect(after.links).toEqual([]);
    expect(after.plainText).toBe(before.plainText);
  });

  it('keeps the formatting around mentions', () => {
    const body = `*cc @[Theo](user:${THEO})* and **@[Theo](user:${THEO})**`;
    expect(edited(body)).toBe(body);
  });

  it('keeps the formatting of bare URLs', () => {
    const body = 'see *https://example.com/a* and **https://example.com/b**';
    expect(edited(body)).toBe(body);
  });

  it('escapes the text of a link’s label, URLs and all, so it stays text', () => {
    const body = '[see https://x.test/\\_a\\_ and \\`b\\`](https://y.test)';
    expect(edited(body)).toBe(body);
  });

  it('leaves a # in a link as it is: links hold no hashtags', () => {
    const body = 'see https://y.test/(#b) and [notes (#c)](https://z.test)';
    expect(edited(body)).toBe(body);
  });

  it('writes a bare URL as typed, however its address was encoded', () => {
    expect(edited('https://bücher.example/ä?q=ü')).toBe('https://bücher.example/ä?q=ü');
  });

  it('writes a bare URL that would run into what follows as a link', () => {
    expect(edited('see https://x.test/a\\<https://y.test>')).toBe(
      'see [https://x.test/a\\\\](<https://x.test/a%5C>)https://y.test'
    );
  });

  it('keeps a code block in a quote or list item as code, so nothing in it comes alive', () => {
    const mention = `@[Theo](user:${THEO})`;
    const fence = '```';
    expect(
      edited(`> ${fence}\n> #tag and *stars*\n> ${fence}\n\n- ${fence}\n  ${mention}\n  ${fence}`)
    ).toBe(`> \`#tag and *stars*\`\n\n- \`${mention}\``);
  });

  it('keeps an escaped or encoded # as text, not a hashtag', () => {
    const editor = newEditor();
    editor.update(() => $importBody('\\#literal, &#35;also and #tag'), {discrete: true});

    expect(editor.getEditorState().read(() => $exportBody())).toBe(
      '\\#literal, \\#also and #tag'
    );
    expect(editor.getEditorState().read(() => $countMentionsAndHashtags()).hashtags).toBe(1);
  });
});

describe('escapeLineStarts', () => {
  it('leaves ordinary lines and inline syntax alone', () => {
    expect(escapeLineStarts('#tag at the start\n**bold**\n[link](https://x.example)')).toBe(
      '#tag at the start\n**bold**\n[link](https://x.example)'
    );
  });

  it('drops leading spaces, which would otherwise make a code block', () => {
    expect(escapeLineStarts('    indented')).toBe('indented');
  });
});

describe('editing from the parser’s AST', () => {
  // Trees written by hand pin the Markdown written; fixtures.test.ts runs every shared fixture.
  function roundTrip(blocks: Block[]): string {
    const editor = newEditor();
    editor.update(() => $importBeaconAst(blocks), {discrete: true});
    return editor.getEditorState().read(() => $exportBody());
  }

  it('turns inline content back into the same Markdown', () => {
    expect(
      roundTrip([
        {
          type: 'paragraph',
          children: [
            {type: 'text', text: 'Hi '},
            {type: 'mention', userId: THEO, name: 'Theo'},
            {type: 'text', text: ', see '},
            {type: 'hashtag', tag: 'launch', text: 'Launch'},
            {type: 'break'},
            {type: 'strong', children: [{type: 'em', children: [{type: 'text', text: 'both'}]}]},
            {type: 'text', text: ' '},
            {type: 'link', href: 'https://x.example/a', children: [{type: 'text', text: 'docs'}]},
            {type: 'text', text: ' '},
            {
              type: 'link',
              href: 'https://x.example/b_c',
              children: [{type: 'text', text: 'https://x.example/b_c'}]
            }
          ]
        }
      ])
    ).toBe(
      `Hi @[Theo](user:${THEO}), see #Launch\n` +
        '***both*** [docs](https://x.example/a) https://x.example/b_c'
    );
  });

  it('writes a bare URL as typed when the address’s scheme is in another case', () => {
    expect(
      roundTrip([
        {
          type: 'paragraph',
          children: [
            {
              type: 'link',
              href: 'https://example.com/Path',
              children: [{type: 'text', text: 'HTTPS://Example.com/Path'}]
            }
          ]
        }
      ])
    ).toBe('HTTPS://Example.com/Path');
  });

  it('keeps a literal # as text, and mailto links explicit', () => {
    expect(
      roundTrip([
        {
          type: 'paragraph',
          children: [
            {type: 'text', text: '#literal and '},
            {type: 'hashtag', tag: 'tag', text: 'tag'},
            {type: 'text', text: ', write to '},
            {
              type: 'link',
              href: 'mailto:ops@northwind.example',
              children: [{type: 'text', text: 'mailto:ops@northwind.example'}]
            }
          ]
        }
      ])
    ).toBe(
      '\\#literal and #tag, write to [mailto:ops@northwind.example](mailto:ops@northwind.example)'
    );
  });

  it('turns blocks back into the same Markdown', () => {
    expect(
      roundTrip([
        {type: 'heading', level: 1, children: [{type: 'text', text: 'Title'}]},
        {
          type: 'list',
          ordered: false,
          start: null,
          items: [
            [{type: 'paragraph', children: [{type: 'text', text: 'One'}]}],
            [
              {type: 'paragraph', children: [{type: 'text', text: 'Two'}]},
              {
                type: 'list',
                ordered: true,
                start: 1,
                items: [[{type: 'paragraph', children: [{type: 'text', text: 'Two.one'}]}]]
              }
            ]
          ]
        },
        {
          type: 'quote',
          children: [
            {type: 'paragraph', children: [{type: 'text', text: 'First'}]},
            {type: 'paragraph', children: [{type: 'text', text: 'Second'}]}
          ]
        },
        {type: 'code', lang: null, text: 'line 1\n\tline 2'},
        {type: 'divider'}
      ])
    ).toBe(
      '# Title\n\n- One\n- Two\n    1. Two.one\n\n> First\n> \n> Second\n\n' +
        '```\nline 1\n\tline 2\n```\n\n---'
    );
  });
});
