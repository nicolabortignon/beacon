import {extractBeaconMarkdown, parseBeaconMarkdown} from '@beacon/core';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  createEditor,
  type Klass,
  type LexicalNode
} from 'lexical';
import {describe, expect, it} from 'vitest';
import {$importBeaconAst} from '../importAst';
import {$exportBody} from '../markdown';
import {COMPOSER_NODES, POST_COMPOSER_NODES} from '../nodes';
import {$createImageNode, $isImageNode, type ImageRef} from './ImageNode';

// Images placed in a post's text: written as image blocks, read back as image nodes.

const A = '01940000-0000-7000-8000-00000000000a';
const B = '01940000-0000-7000-8000-00000000000b';

function newEditor(nodes: ReadonlyArray<Klass<LexicalNode>> = POST_COMPOSER_NODES) {
  return createEditor({
    namespace: 'test',
    nodes: [...nodes],
    onError: error => {
      throw error;
    }
  });
}

/** The Markdown the composer writes for what `build` creates. */
function exported(
  build: () => void,
  options?: {imageId?: (ref: ImageRef) => string | null}
): string {
  const editor = newEditor();
  editor.update(build, {discrete: true});
  return editor.getEditorState().read(() => $exportBody(options));
}

const paragraph = (text: string) => $createParagraphNode().append($createTextNode(text));

/** What the editor holds once `body` is opened for editing: each top-level node, described. */
function imported(
  body: string,
  {
    nodes = POST_COMPOSER_NODES,
    isPlaceable
  }: {
    nodes?: ReadonlyArray<Klass<LexicalNode>>;
    isPlaceable?: (attachmentId: string) => boolean;
  } = {}
) {
  const editor = newEditor(nodes);
  editor.update(() => $importBeaconAst(parseBeaconMarkdown(body), {isPlaceable}), {
    discrete: true
  });
  return editor.getEditorState().read(() =>
    $getRoot()
      .getChildren()
      .map(node =>
        $isImageNode(node)
          ? {image: node.getRef().attachmentId, alt: node.getAlt()}
          : `${node.getType()}: ${node.getTextContent()}`
      )
  );
}

/** `body` opened for editing and written out again untouched. */
function roundTrip(body: string): string {
  const editor = newEditor();
  editor.update(() => $importBeaconAst(parseBeaconMarkdown(body)), {discrete: true});
  return editor.getEditorState().read(() => $exportBody());
}

describe('writing images placed in the text', () => {
  it('writes each image as an image block on its own, between paragraphs', () => {
    const body = exported(() => {
      $getRoot().append(
        paragraph('Look at this:'),
        $createImageNode({attachmentId: A, alt: 'The new office'}),
        paragraph('More text')
      );
    });

    expect(body).toBe(`Look at this:\n\n![The new office](attachment:${A})\n\nMore text`);
    expect(parseBeaconMarkdown(body)).toEqual([
      {type: 'paragraph', children: [{type: 'text', text: 'Look at this:'}]},
      {type: 'image', attachmentId: A, alt: 'The new office'},
      {type: 'paragraph', children: [{type: 'text', text: 'More text'}]}
    ]);
  });

  it('writes consecutive images as consecutive image blocks, and an empty alt as empty', () => {
    const body = exported(() => {
      $getRoot().append(
        $createImageNode({attachmentId: A}),
        $createImageNode({attachmentId: B, alt: 'Second'}),
        $createParagraphNode()
      );
    });

    expect(body).toBe(`![](attachment:${A})\n\n![Second](attachment:${B})`);
    expect(extractBeaconMarkdown(body).images).toEqual([
      {attachmentId: A, alt: ''},
      {attachmentId: B, alt: 'Second'}
    ]);
  });

  it('escapes alt text, so punctuation and Markdown characters read back exactly', () => {
    const alt = 'Sam\'s *bold* [plan] #launch @[V](user:x) `code` \\ <b> & ~~done~~! (1/2)';
    const body = exported(() => {
      $getRoot().append($createImageNode({attachmentId: A, alt}));
    });

    expect(extractBeaconMarkdown(body)).toMatchObject({
      images: [{attachmentId: A, alt}],
      hashtags: [],
      mentions: [],
      plainText: ''
    });
  });

  it('keeps alt text on one line, without invisible formatting, as the server wants it', () => {
    const body = exported(() => {
      $getRoot().append($createImageNode({attachmentId: A, alt: ' One\nline\u200b\u202e \t'}));
    });

    expect(extractBeaconMarkdown(body).images).toEqual([{attachmentId: A, alt: 'One line'}]);
  });

  it('keeps the characters that stand in for Markdown out of alt text', () => {
    // The export writes `*` in the text as a stand-in (U+FDD0–U+FDEF), then puts it back; one in
    // the alt text would come back as a backslash.
    const body = exported(() => {
      $getRoot().append(
        paragraph('a*b'),
        $createImageNode({attachmentId: A, alt: 'x\ufdd0y\ufdefz'})
      );
    });

    expect(extractBeaconMarkdown(body).images).toEqual([{attachmentId: A, alt: 'xyz'}]);
  });

  it('writes, with the composer’s attachments, only images that can be placed, each once', () => {
    const ids: Record<string, string> = {'attachment-1': A, 'attachment-2': B};
    const body = exported(
      () => {
        $getRoot().append(
          $createImageNode({draftKey: 'attachment-1', alt: 'Uploaded'}),
          // Still uploading, or taken out of the post since (brought back by undo).
          $createImageNode({draftKey: 'attachment-9', alt: 'Not there'}),
          paragraph('Between'),
          $createImageNode({attachmentId: B, alt: 'Existing'}),
          // The same image again (pasted): the server takes each image once.
          $createImageNode({draftKey: 'attachment-1', alt: 'Again'})
        );
      },
      {imageId: ({draftKey, attachmentId}) => (draftKey ? (ids[draftKey] ?? null) : attachmentId)}
    );

    expect(extractBeaconMarkdown(body).images).toEqual([
      {attachmentId: A, alt: 'Uploaded'},
      {attachmentId: B, alt: 'Existing'}
    ]);
    expect(parseBeaconMarkdown(body).map(block => block.type)).toEqual([
      'image',
      'paragraph',
      'image'
    ]);
  });
});

describe('opening a post with images for editing', () => {
  it('makes each image block an image node, splitting the paragraph it was in', () => {
    expect(imported(`Look at this:\n![The office](attachment:${A})\nMore`)).toEqual([
      'paragraph: Look at this:',
      {image: A, alt: 'The office'},
      'paragraph: More'
    ]);
  });

  it('leaves a paragraph after an image that ends the post, to type in', () => {
    expect(imported(`Text\n\n![](attachment:${A})`)).toEqual([
      'paragraph: Text',
      {image: A, alt: ''},
      'paragraph: '
    ]);
  });

  it('places an image from a quote or a list item right after the quote or the list', () => {
    expect(
      imported(
        `> Quoted\n>\n> ![q](attachment:${A})\n>\n> more\n\n- ![l](attachment:${B})\n- item\n\nEnd`
      )
    ).toEqual([
      'quote: Quoted\n\nmore',
      {image: A, alt: 'q'},
      'list: item',
      {image: B, alt: 'l'},
      'paragraph: End'
    ]);
  });

  it('shows an image that isn’t one of the post’s images, or is placed again, as its alt text', () => {
    expect(
      imported(
        `![Ours](attachment:${A})\n\n![Not ours](attachment:${B})\n\n![Again](attachment:${A})`,
        {isPlaceable: id => id === A}
      )
    ).toEqual([{image: A, alt: 'Ours'}, 'paragraph: Not ours', 'paragraph: Again']);
  });

  it('shows images as their alt text in an editor without images (comments)', () => {
    expect(
      imported(`Before\n![The office](attachment:${A})\n![](attachment:${B})\nAfter`, {
        nodes: COMPOSER_NODES
      })
    ).toEqual(['paragraph: Before', 'paragraph: The office', 'paragraph: After']);
  });

  it('writes a post with images back exactly as it was written', () => {
    const bodies = [
      `Intro\n\n![The office](attachment:${A})\n\nOutro`,
      `![one](attachment:${A})\n\n![two](attachment:${B})`,
      `![](attachment:${A})`,
      `**Bold** text\n\n![Sam\\'s \\*plan\\* \\#1](attachment:${A})\n\n- a list`
    ];
    for (const body of bodies) expect(roundTrip(body)).toBe(body);
  });

  it('reads a post written with images on lines of a paragraph back as the same post', () => {
    const body = `Look:\n![a](attachment:${A})\n![b](attachment:${B})\nMore`;
    expect(parseBeaconMarkdown(roundTrip(body))).toEqual(parseBeaconMarkdown(body));
  });
});
