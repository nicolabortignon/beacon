import {$createListItemNode, $createListNode} from '@lexical/list';
import {$createQuoteNode} from '@lexical/rich-text';
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isNodeSelection,
  $isRangeSelection,
  createEditor,
  type LexicalEditor,
  type TextNode
} from 'lexical';
import {describe, expect, it} from 'vitest';
import {POST_COMPOSER_NODES} from '../nodes';
import {$imageBeside, $imageRefs, $insertImage, $takeOut} from './imageCommands';
import {$createImageNode, $isImageNode} from './ImageNode';

// What the editor does with images, on its own content: where they go in, what Backspace and
// Delete find beside the caret, and where the caret goes when they're taken out.

function newEditor(): LexicalEditor {
  return createEditor({
    namespace: 'test',
    nodes: POST_COMPOSER_NODES,
    onError: error => {
      throw error;
    }
  });
}

function run(editor: LexicalEditor, update: () => void) {
  editor.update(update, {discrete: true});
}

/** The top-level blocks, described: an image by its draft key, anything else by its text. */
function blocks(editor: LexicalEditor) {
  return editor.getEditorState().read(() =>
    $getRoot()
      .getChildren()
      .map(node =>
        $isImageNode(node)
          ? `image ${node.getRef().draftKey}`
          : `${node.getType()}: ${node.getTextContent()}`
      )
  );
}

/**
 * Where the caret is: the text of its block and how many characters of it come before the caret,
 * or the nodes selected.
 */
function caret(editor: LexicalEditor) {
  return editor.getEditorState().read(() => {
    const selection = $getSelection();
    if ($isNodeSelection(selection)) {
      return selection
        .getNodes()
        .map(node => ($isImageNode(node) ? `image ${node.getRef().draftKey}` : node.getType()));
    }
    if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null;
    const block = selection.anchor.getNode().getTopLevelElementOrThrow();
    const before = $createRangeSelection();
    before.anchor.set(block.getKey(), 0, 'element');
    before.focus.set(selection.anchor.key, selection.anchor.offset, selection.anchor.type);
    return {block: block.getTextContent(), at: before.getTextContent().length};
  });
}

/** An editor holding `text` in one paragraph, with the caret at `offset`. */
function withText(text: string, offset: number): LexicalEditor {
  const editor = newEditor();
  run(editor, () => {
    const node = $createTextNode(text);
    $getRoot().append($createParagraphNode().append(node));
    node.select(offset, offset);
  });
  return editor;
}

const image = (key: string) => $createImageNode({draftKey: key});

describe('inserting an image', () => {
  it('splits the paragraph at the caret, and puts the caret after the image', () => {
    const editor = withText('Hello world', 6);

    run(editor, () => $insertImage(image('a')));

    expect(blocks(editor)).toEqual(['paragraph: Hello ', 'image a', 'paragraph: world']);
    expect(caret(editor)).toEqual({block: 'world', at: 0});
  });

  it('takes an empty line’s place, keeping the line after it, so several go in order', () => {
    const editor = newEditor();
    run(editor, () => {
      const paragraph = $createParagraphNode();
      $getRoot().append(paragraph);
      paragraph.select();
    });

    run(editor, () => {
      $insertImage(image('a'));
      $insertImage(image('b'));
    });

    expect(blocks(editor)).toEqual(['image a', 'image b', 'paragraph: ']);
    expect(caret(editor)).toEqual({block: '', at: 0});
  });

  it('leaves a line to type in after an image put at the end of the text', () => {
    const editor = withText('Hello', 5);

    run(editor, () => $insertImage(image('a')));

    expect(blocks(editor)).toEqual(['paragraph: Hello', 'image a', 'paragraph: ']);
    expect(caret(editor)).toEqual({block: '', at: 0});
  });

  it('puts an image in a quote or a list between two parts of it, at the top level', () => {
    const editor = newEditor();
    run(editor, () => {
      const quoted = $createTextNode('quoted text');
      $getRoot().append(
        $createQuoteNode().append(quoted),
        $createListNode('bullet').append($createListItemNode().append($createTextNode('item')))
      );
      quoted.select(6, 6);
    });

    run(editor, () => $insertImage(image('a')));

    expect(blocks(editor)).toEqual(['quote: quoted', 'image a', 'quote:  text', 'list: item']);
  });
});

describe('the image beside the caret', () => {
  function layout() {
    const editor = newEditor();
    const texts: Record<string, TextNode> = {};
    run(editor, () => {
      texts.before = $createTextNode('Before');
      texts.after = $createTextNode('After');
      $getRoot().append(
        $createParagraphNode().append(texts.before),
        image('a'),
        $createParagraphNode().append(texts.after)
      );
    });
    const beside = (node: 'before' | 'after', offset: number, isBackward: boolean) => {
      let found: string | null = null;
      run(editor, () => {
        texts[node]!.select(offset, offset);
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return;
        found = $imageBeside(selection, isBackward)?.image.getRef().draftKey ?? null;
      });
      return found;
    };
    return beside;
  }

  it('is the image right before the start of a line (Backspace) or after its end (Delete)', () => {
    const beside = layout();
    expect(beside('after', 0, true)).toBe('a');
    expect(beside('before', 6, false)).toBe('a');
  });

  it('isn’t there with text between', () => {
    const beside = layout();
    expect(beside('after', 2, true)).toBeNull();
    expect(beside('before', 5, false)).toBeNull();
    // The other way, there's no image.
    expect(beside('after', 5, false)).toBeNull();
    expect(beside('before', 0, true)).toBeNull();
  });
});

describe('taking images out', () => {
  function threeBlocks() {
    const editor = newEditor();
    run(editor, () => {
      $getRoot().append(
        $createParagraphNode().append($createTextNode('Before')),
        image('a'),
        image('b'),
        $createParagraphNode().append($createTextNode('After'))
      );
    });
    const takeOut = (keys: string[], direction: 'backward' | 'forward') => {
      let refs: unknown[] = [];
      run(editor, () => {
        const nodes = $getRoot()
          .getChildren()
          .filter($isImageNode)
          .filter(node => keys.includes(node.getRef().draftKey ?? ''));
        refs = $takeOut(nodes, direction);
      });
      return refs;
    };
    return {editor, takeOut};
  }

  it('puts the caret at the end of what came before (Backspace), or on the image there', () => {
    const {editor, takeOut} = threeBlocks();

    expect(takeOut(['b'], 'backward')).toEqual([{draftKey: 'b', attachmentId: null}]);
    expect(caret(editor)).toEqual(['image a']);

    takeOut(['a'], 'backward');
    expect(blocks(editor)).toEqual(['paragraph: Before', 'paragraph: After']);
    expect(caret(editor)).toEqual({block: 'Before', at: 6});
  });

  it('puts the caret at the start of what came after (Delete)', () => {
    const {editor, takeOut} = threeBlocks();

    takeOut(['a', 'b'], 'forward');

    expect(caret(editor)).toEqual({block: 'After', at: 0});
    expect(editor.getEditorState().read($imageRefs)).toEqual([]);
  });

  it('leaves a line to type in when an image was all there was', () => {
    const editor = newEditor();
    run(editor, () => $getRoot().append(image('a')));

    run(editor, () => $takeOut($getRoot().getChildren().filter($isImageNode), 'backward'));

    expect(blocks(editor)).toEqual(['paragraph: ']);
    expect(caret(editor)).toEqual({block: '', at: 0});
  });
});
