import {parseBeaconMarkdown, serializeMention} from '@beacon/core';
import {AutoLinkPlugin} from '@lexical/react/LexicalAutoLinkPlugin';
import {type InitialConfigType, LexicalComposer} from '@lexical/react/LexicalComposer';
import {useLexicalComposerContext} from '@lexical/react/LexicalComposerContext';
import {ContentEditable} from '@lexical/react/LexicalContentEditable';
import {EditorRefPlugin} from '@lexical/react/LexicalEditorRefPlugin';
import {LexicalErrorBoundary} from '@lexical/react/LexicalErrorBoundary';
import {HistoryPlugin} from '@lexical/react/LexicalHistoryPlugin';
import {HorizontalRulePlugin} from '@lexical/react/LexicalHorizontalRulePlugin';
import {LinkPlugin} from '@lexical/react/LexicalLinkPlugin';
import {ListPlugin} from '@lexical/react/LexicalListPlugin';
import {MarkdownShortcutPlugin} from '@lexical/react/LexicalMarkdownShortcutPlugin';
import {OnChangePlugin} from '@lexical/react/LexicalOnChangePlugin';
import {RichTextPlugin} from '@lexical/react/LexicalRichTextPlugin';
import {Button, Content, InlineAlert} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {
  $createTextNode,
  $getRoot,
  $isParagraphNode,
  $createParagraphNode,
  COMMAND_PRIORITY_EDITOR,
  COMMAND_PRIORITY_HIGH,
  type EditorState,
  KEY_DOWN_COMMAND,
  KEY_ESCAPE_COMMAND,
  type LexicalEditor
} from 'lexical';
import {type Ref, useEffect, useId, useImperativeHandle, useMemo, useRef, useState} from 'react';
import {FormatGuardPlugin, SafeLinksPlugin, URL_MATCHERS} from '../../../composer/Composer';
import {$importBeaconAst} from '../../../composer/importAst';
import {
  $countMentionsAndHashtags,
  $exportBody,
  BEACON_TRANSFORMERS
} from '../../../composer/markdown';
import {$createMentionNode} from '../../../composer/MentionNode';
import {COMPOSER_NODES} from '../../../composer/nodes';
import {composerTheme} from '../../../composer/theme';
import {isAllowedUrl, refocus} from '../../../composer/Toolbar';
import {TypeaheadPlugin} from '../../../composer/TypeaheadPlugin';
import {commentBodyProblem} from './commentBody';

// The comment composer: the post composer's editor (Markdown shortcuts, mentions, hashtags and
// safe links) without its toolbar, in a compact frame. Enter sends; Shift+Enter starts a new line.
// It loads with Lexical, in the composer's chunk (see LazyCommentEditor.tsx).

const frame = style({
  display: 'flex',
  flexDirection: 'column',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-300',
  borderRadius: 'lg',
  backgroundColor: 'layer-2'
});

const editorArea = style({
  position: 'relative',
  borderRadius: 'default',
  margin: 2,
  outlineStyle: {default: 'none', ':focus-within': 'solid'},
  outlineWidth: 2,
  outlineColor: 'focus-ring'
});

const editable = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minHeight: 24,
  maxHeight: 240,
  overflow: 'auto',
  paddingX: 12,
  paddingY: 8,
  outlineStyle: 'none',
  font: 'body',
  color: 'body',
  overflowWrap: 'anywhere'
});

const placeholderText = style({
  position: 'absolute',
  top: 8,
  insetStart: 12,
  font: 'body',
  color: 'gray-600',
  pointerEvents: 'none',
  userSelect: 'none'
});

const footer = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  paddingX: 12,
  paddingBottom: 8
});

const hint = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700'
});

const column = style({display: 'flex', flexDirection: 'column', gap: 8});

/** What a page can do with a comment editor it holds. */
export interface CommentEditorHandle {
  focus(): void;
  /** Adds a mention of someone at the end of the text, then a space, with the caret after it. */
  addMention(name: string, userId: string): void;
  /** Puts back text that wasn't posted, before anything typed since. */
  restore(body: string): void;
}

export interface CommentEditorProps {
  /** The text box's accessible name: "Write a comment", "Write a reply", "Edit comment". */
  label: string;
  placeholder: string;
  /** The send button: "Comment", "Reply" or "Save". */
  submitLabel: string;
  /** Beacon Markdown to start from (a comment being edited). */
  initialBody?: string;
  /** Someone to mention at the start (answering a reply). */
  initialMention?: {name: string; userId: string} | null;
  autoFocus?: boolean;
  /** Called with a body that passed the checks. */
  onSubmit: (body: string) => void;
  /** Empty the editor once the body is handed over (new comments, which are shown at once). */
  clearOnSubmit?: boolean;
  /** Offers Cancel, which Escape also does (editing). */
  onCancel?: () => void;
  isPending?: boolean;
  /** Why the server refused the last attempt. */
  error?: string | null;
  handleRef?: Ref<CommentEditorHandle>;
}

function readBody(editor: LexicalEditor) {
  return editor.getEditorState().read(() => ({
    body: $exportBody(),
    counts: $countMentionsAndHashtags()
  }));
}

function isEmpty(state: EditorState): boolean {
  return state.read(() => $getRoot().getTextContent().trim() === '');
}

/** The editor's content: a comment's Markdown, then a mention (and a space to type after). */
function $initialContent(body: string | undefined, mention: CommentEditorProps['initialMention']) {
  const markdown = [body, mention && serializeMention(mention.name, mention.userId)]
    .filter(Boolean)
    .join(' ');
  $importBeaconAst(parseBeaconMarkdown(markdown));
  if (mention) {
    const last = $getRoot().getLastChild();
    if ($isParagraphNode(last)) last.append($createTextNode(' '));
  }
}

/** A compact editor for a comment or reply, or for editing one. */
export function CommentEditor({
  label,
  placeholder,
  submitLabel,
  initialBody,
  initialMention,
  autoFocus = false,
  onSubmit,
  clearOnSubmit = false,
  onCancel,
  isPending = false,
  error = null,
  handleRef
}: CommentEditorProps) {
  const editorRef = useRef<LexicalEditor | null>(null);
  const [empty, setEmpty] = useState(!initialBody && !initialMention);
  const [problem, setProblem] = useState<string | null>(null);
  const hintId = useId();
  const errorId = useId();

  const initialConfig = useMemo<InitialConfigType>(
    () => ({
      namespace: 'beacon-comment',
      theme: composerTheme,
      nodes: COMPOSER_NODES,
      onError: reason => {
        throw reason;
      },
      editorState:
        initialBody || initialMention
          ? () => $initialContent(initialBody, initialMention)
          : undefined
    }),
    // Set up once; later changes to the props don't reset what's being written.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useImperativeHandle(
    handleRef,
    () => ({
      focus() {
        const editor = editorRef.current;
        if (editor) editor.update(() => $getRoot().selectEnd(), {onUpdate: () => refocus(editor)});
      },
      addMention(name, userId) {
        const editor = editorRef.current;
        if (!editor) return;
        editor.update(
          () => {
            const root = $getRoot();
            const last = root.getLastChild();
            const paragraph = $isParagraphNode(last) ? last : $createParagraphNode();
            if (paragraph !== last) root.append(paragraph);
            const text = paragraph.getTextContent();
            if (text !== '' && !/\s$/.test(text)) paragraph.append($createTextNode(' '));
            paragraph.append($createMentionNode(name, userId), $createTextNode(' '));
            root.selectEnd();
          },
          {onUpdate: () => refocus(editor)}
        );
      },
      restore(body) {
        const editor = editorRef.current;
        if (!editor) return;
        editor.update(() => {
          const typed = $getRoot().getTextContent().trim() === '' ? '' : $exportBody();
          $importBeaconAst(parseBeaconMarkdown(typed ? `${body}\n\n${typed}` : body));
          $getRoot().selectEnd();
        });
      }
    }),
    []
  );

  function submit() {
    const editor = editorRef.current;
    if (!editor || isPending) return;
    const {body, counts} = readBody(editor);
    const reason = commentBodyProblem(body, counts);
    setProblem(reason);
    if (reason) return;
    if (clearOnSubmit) editor.update(() => $getRoot().clear().append($createParagraphNode()));
    onSubmit(body);
  }

  const shown = problem ?? error;
  return (
    <div className={column}>
      <LexicalComposer initialConfig={initialConfig}>
        <div className={frame}>
          <div className={editorArea}>
            <RichTextPlugin
              contentEditable={
                <ContentEditable
                  aria-label={label}
                  aria-describedby={shown ? `${hintId} ${errorId}` : hintId}
                  aria-multiline
                  aria-autocomplete="list"
                  aria-haspopup="listbox"
                  role="textbox"
                  className={editable}
                  aria-placeholder={placeholder}
                  placeholder={<div className={placeholderText}>{placeholder}</div>}
                />
              }
              ErrorBoundary={LexicalErrorBoundary}
            />
          </div>
          <div className={footer}>
            <span id={hintId} className={hint}>
              {`Enter to ${onCancel ? 'save' : 'send'}, Shift+Enter for a new line`}
            </span>
            <div className={style({display: 'flex', gap: 8})}>
              {onCancel && (
                <Button variant="secondary" onPress={onCancel}>
                  Cancel
                </Button>
              )}
              <Button
                variant="primary"
                isDisabled={empty}
                isPending={isPending}
                onPress={submit}>
                {submitLabel}
              </Button>
            </div>
          </div>
        </div>
        <HistoryPlugin />
        <ListPlugin />
        <LinkPlugin validateUrl={isAllowedUrl} />
        <AutoLinkPlugin matchers={URL_MATCHERS} />
        <HorizontalRulePlugin />
        <MarkdownShortcutPlugin transformers={BEACON_TRANSFORMERS} />
        <TypeaheadPlugin />
        <SafeLinksPlugin />
        <FormatGuardPlugin />
        <EnterToSendPlugin onSubmit={submit} />
        {onCancel && <EscapeToCancelPlugin onCancel={onCancel} />}
        <EditorRefPlugin editorRef={editorRef} />
        <OnChangePlugin ignoreSelectionChange onChange={state => setEmpty(isEmpty(state))} />
        {autoFocus && <AutoFocus />}
      </LexicalComposer>
      {shown && (
        <InlineAlert variant="negative">
          <Content>
            <span id={errorId}>{shown}</span>
          </Content>
        </InlineAlert>
      )}
    </div>
  );
}

/** Whether the arrow keys are on one of the mention or hashtag suggestions, which Enter picks. */
function isSuggestionHighlighted(editor: LexicalEditor): boolean {
  const root = editor.getRootElement();
  const id = root?.getAttribute('aria-activedescendant');
  return Boolean(id && root?.getAttribute('aria-controls') && document.getElementById(id));
}

/** Enter sends (Control or ⌘ too), unless it's picking a suggestion; Shift+Enter is a new line. */
function EnterToSendPlugin({onSubmit}: {onSubmit: () => void}) {
  const [editor] = useLexicalComposerContext();
  const submit = useRef(onSubmit);
  useEffect(() => {
    submit.current = onSubmit;
  });
  useEffect(
    () =>
      editor.registerCommand(
        KEY_DOWN_COMMAND,
        event => {
          if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.isComposing) {
            return false;
          }
          if (isSuggestionHighlighted(editor)) return false;
          event.preventDefault();
          submit.current();
          return true;
        },
        COMMAND_PRIORITY_HIGH
      ),
    [editor]
  );
  return null;
}

/** Escape cancels editing, once any open suggestions have had it. */
function EscapeToCancelPlugin({onCancel}: {onCancel: () => void}) {
  const [editor] = useLexicalComposerContext();
  const cancel = useRef(onCancel);
  useEffect(() => {
    cancel.current = onCancel;
  });
  useEffect(
    () =>
      editor.registerCommand(
        KEY_ESCAPE_COMMAND,
        () => {
          cancel.current();
          return true;
        },
        COMMAND_PRIORITY_EDITOR
      ),
    [editor]
  );
  return null;
}

/** Puts the caret at the end of the text. */
function AutoFocus() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    editor.update(() => $getRoot().selectEnd(), {onUpdate: () => refocus(editor)});
  }, [editor]);
  return null;
}
