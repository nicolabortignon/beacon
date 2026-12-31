import {
  $applyNodeReplacement,
  $getState,
  $setState,
  addClassNamesToElement,
  createState,
  type EditorConfig,
  type LexicalNode,
  TextNode
} from 'lexical';

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');

const userIdState = createState('userId', {parse: asString});
const nameState = createState('name', {parse: asString});

/**
 * A mention of a person in the composer: shown as "@Name", kept with the person's ID, and
 * written out as `@[Name](user:<id>)`. It's one token: Backspace removes it whole, and typing
 * next to it starts new text.
 */
export class MentionNode extends TextNode {
  $config() {
    return this.config('beacon-mention', {
      extends: TextNode,
      stateConfigs: [
        {stateConfig: userIdState, flat: true},
        {stateConfig: nameState, flat: true}
      ]
    });
  }

  createDOM(config: EditorConfig): HTMLElement {
    const element = super.createDOM(config);
    addClassNamesToElement(element, (config.theme as {mention?: string}).mention);
    element.dataset.userId = this.getUserId();
    return element;
  }

  getUserId(): string {
    return $getState(this, userIdState);
  }

  getName(): string {
    return $getState(this, nameState);
  }

  canInsertTextBefore(): boolean {
    return false;
  }

  canInsertTextAfter(): boolean {
    return false;
  }

  isTextEntity(): true {
    return true;
  }
}

export function $createMentionNode(name: string, userId: string): MentionNode {
  const node = $applyNodeReplacement(new MentionNode(`@${name}`));
  $setState(node, userIdState, userId.toLowerCase());
  $setState(node, nameState, name);
  return node.setMode('token');
}

export function $isMentionNode(node: LexicalNode | null | undefined): node is MentionNode {
  return node instanceof MentionNode;
}
