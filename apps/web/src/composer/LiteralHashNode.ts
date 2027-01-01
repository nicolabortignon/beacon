import {$applyNodeReplacement, type LexicalNode, TextNode} from 'lexical';

/**
 * A `#` written escaped (`\#`) or encoded (`&#35;`) in a post: it reads as a `#`, never starts a
 * hashtag, and is written back escaped. One token: Backspace removes it, and typing next to it
 * starts new text (a `#` typed there is an ordinary one).
 */
export class LiteralHashNode extends TextNode {
  $config() {
    return this.config('beacon-literal-hash', {extends: TextNode});
  }

  canInsertTextBefore(): boolean {
    return false;
  }

  canInsertTextAfter(): boolean {
    return false;
  }
}

export function $createLiteralHashNode(): LiteralHashNode {
  return $applyNodeReplacement(new LiteralHashNode('#')).setMode('token');
}

export function $isLiteralHashNode(node: LexicalNode | null | undefined): node is LiteralHashNode {
  return node instanceof LiteralHashNode;
}
