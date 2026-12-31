import {type GroupRef, parseBeaconMarkdown, POST_LIMITS, type Post} from '@beacon/core';
import {$isAutoLinkNode, LinkNode} from '@lexical/link';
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
import {Button, Content, InlineAlert, Picker, PickerItem, Text} from '@react-spectrum/s2';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {$createHeadingNode, HeadingNode} from '@lexical/rich-text';
import {
  $createParagraphNode,
  $getRoot,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_HIGH,
  type EditorState,
  FORMAT_TEXT_COMMAND,
  KEY_DOWN_COMMAND,
  type LexicalEditor,
  mergeRegister,
  type TextFormatType,
  TextNode
} from 'lexical';
import {type ReactNode, useEffect, useId, useMemo, useRef, useState} from 'react';
import {audienceOf, PrivacyIcon} from '../groups/privacy';
import {errorMessage} from '../lib/errors';
import {formatWait} from '../lib/format';
import {problemOf} from '../lib/http';
import {userSummaryOf} from '../lib/people';
import {postsApi, storePost} from '../lib/posts';
import {setupStatusQuery, useCurrentUser} from '../lib/session';
import {toast} from '../lib/toast';
import {sendNewPost} from '../lib/unsent';
import {$importBeaconAst} from './importAst';
import {$countMentionsAndHashtags, $exportBody, BEACON_TRANSFORMERS} from './markdown';
import {COMPOSER_NODES} from './nodes';
import {composerTheme} from './theme';
import {isAllowedUrl, refocus, shortcut, Toolbar} from './Toolbar';
import {TypeaheadPlugin} from './TypeaheadPlugin';


/** Bare URLs become links as they're typed, the way readers will see them. */
const URL_MATCHERS = [
  (text: string) => {
    const match = /\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/i.exec(text);
    return match
      ? {index: match.index, length: match[0].length, text: match[0], url: match[0]}
      : null;
  }
];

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
  minHeight: 96,
  maxHeight: 480,
  overflow: 'auto',
  padding: 12,
  outlineStyle: 'none',
  font: 'body',
  color: 'body',
  overflowWrap: 'anywhere'
});

const placeholder = style({
  position: 'absolute',
  top: 12,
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
  gap: 12,
  paddingX: 12,
  paddingY: 8
});

const audience = style({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  font: 'ui',
  color: 'gray-700'
});

const hint = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700'
});

/** Why a body can't be sent as it is, or null. Mirrors the server's limits. */
export function bodyProblem(
  body: string,
  {mentions, hashtags}: {mentions: number; hashtags: number}
): string | null {
  if (body === '') return 'Write something first.';
  const length = [...body].length;
  if (length > POST_LIMITS.maxLength) {
    return (
      `Posts can be up to ${POST_LIMITS.maxLength.toLocaleString('en-GB')} characters; ` +
      `this one has ${length.toLocaleString('en-GB')}.`
    );
  }
  if (mentions > POST_LIMITS.maxMentions) {
    return `You can mention up to ${POST_LIMITS.maxMentions} people in a post.`;
  }
  if (hashtags > POST_LIMITS.maxHashtags) {
    return `You can use up to ${POST_LIMITS.maxHashtags} different hashtags in a post.`;
  }
  return null;
}

/** The message for an edit the server refused. */
function editError(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.code === 'rate_limited') {
    return `You’re editing quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`;
  }
  const body = problem?.fieldErrors.body;
  if (problem?.code === 'validation_failed' && body) return body;
  return errorMessage(error, {
    group_archived: 'The group has been archived, so its posts can’t change.',
    forbidden: 'You can’t edit this post.',
    not_found: 'This post has been deleted.'
  });
}

/** Reads the editor's content as Beacon Markdown, with the counts the server limits. */
function readBody(editor: LexicalEditor) {
  return editor.getEditorState().read(() => ({
    body: $exportBody(),
    counts: $countMentionsAndHashtags()
  }));
}

function isEmpty(state: EditorState): boolean {
  return state.read(() => $getRoot().getTextContent().trim() === '');
}

export interface PostComposerProps {
  /** Where the post can go: one group (a group's page), or a choice (the home feed). */
  groups: GroupRef[];
  /** Offer `groups` in a picker. */
  showPicker?: boolean;
  /** Put the caret in the editor when it appears: focus was waiting for it. */
  autoFocus?: boolean;
}

/**
 * Writing a new post: a WYSIWYG editor with Markdown shortcuts, mentions and hashtags, saying who
 * will see the post. Control+Enter (⌘Enter on a Mac) posts. The post shows in the feeds at once,
 * and the editor is free for the next one; if the server refuses it, it stays in the feeds as
 * "Not posted", with the reason, to send again, edit or discard (see lib/unsent.ts).
 */
export function PostComposer({groups, showPicker = false, autoFocus}: PostComposerProps) {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  const orgName = useQuery(setupStatusQuery).data?.orgName;
  const editorRef = useRef<LexicalEditor | null>(null);
  const [groupId, setGroupId] = useState<string | null>(
    groups.length === 1 ? (groups[0]?.id ?? null) : null
  );
  const [empty, setEmpty] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const group = groups.find(candidate => candidate.id === groupId) ?? null;
  const audienceId = useId();
  const hintId = useId();

  function submit() {
    const editor = editorRef.current;
    if (!editor || !me) return;
    const {body, counts} = readBody(editor);
    const problem = bodyProblem(body, counts);
    if (problem) {
      setError(problem);
      return;
    }
    if (!group) {
      setError('Choose a group to post in.');
      return;
    }
    setError(null);
    editor.update(() => $getRoot().clear().append($createParagraphNode()));
    void sendNewPost(queryClient, {group, author: userSummaryOf(me), body});
  }

  return (
    <section
      aria-label="New post"
      className={style({display: 'flex', flexDirection: 'column', gap: 8})}>
      {showPicker && (
        <Picker
          label="Post in"
          placeholder="Choose a group"
          items={groups}
          selectedKey={groupId}
          onSelectionChange={key => {
            setGroupId(key === null ? null : String(key));
            setError(null);
          }}
          styles={style({width: 'full', maxWidth: 320})}>
          {item => (
            <PickerItem id={item.id} textValue={item.name}>
              <PrivacyIcon privacy={item.privacy} />
              <Text>{item.name}</Text>
            </PickerItem>
          )}
        </Picker>
      )}
      <EditorFrame
        label="Write a post"
        describedBy={`${audienceId} ${hintId}`}
        editorRef={editorRef}
        autoFocus={autoFocus}
        onSubmit={submit}
        onEmptyChange={setEmpty}>
        <div className={footer}>
          <span id={audienceId} className={audience}>
            {group && (
              <PrivacyIcon
                privacy={group.privacy}
                styles={iconStyle({size: 'S', color: 'neutral'})}
              />
            )}
            {group ? audienceOf(group, orgName) : 'Choose a group to see who can read your post.'}
          </span>
          <div className={style({display: 'flex', alignItems: 'center', gap: 12})}>
            <span id={hintId} className={hint}>{`${shortcut('Enter')} to post`}</span>
            <Button variant="accent" isDisabled={empty} onPress={submit}>
              Post
            </Button>
          </div>
        </div>
      </EditorFrame>
      {error && (
        <InlineAlert variant="negative">
          <Content>{error}</Content>
        </InlineAlert>
      )}
    </section>
  );
}

export interface PostEditorProps {
  post: Post;
  /** Called after saving or cancelling. */
  onDone: () => void;
}

/** Editing a post, in place: the same editor, starting from the post's text. */
export function PostEditor({post, onDone}: PostEditorProps) {
  const queryClient = useQueryClient();
  const editorRef = useRef<LexicalEditor | null>(null);
  // What the editor writes for the post as loaded, which can differ from how it was written (`*`
  // or `_`, say): saving that back would change nothing but mark the post as edited.
  const unchanged = useRef<string | null>(null);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();
  const save = useMutation({
    mutationFn: (body: string) => postsApi.edit(post.id, {body}),
    onSuccess: updated => {
      storePost(queryClient, updated);
      toast('positive', 'Post updated.');
      onDone();
    },
    onError: reason => setError(`Your changes weren’t saved. ${editError(reason)}`)
  });

  function submit() {
    const editor = editorRef.current;
    if (!editor || save.isPending) return;
    const {body, counts} = readBody(editor);
    const problem = bodyProblem(body, counts);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    if (body === unchanged.current || body === post.body) onDone();
    else save.mutate(body);
  }

  return (
    <div className={style({display: 'flex', flexDirection: 'column', gap: 8})}>
      <EditorFrame
        label="Edit post"
        describedBy={hintId}
        editorRef={editorRef}
        initialBody={post.body}
        autoFocus
        onReady={editor => {
          unchanged.current = readBody(editor).body;
        }}
        onSubmit={submit}
        onEmptyChange={setEmpty}>
        <div className={footer}>
          <span id={hintId} className={hint}>{`${shortcut('Enter')} to save`}</span>
          <div className={style({display: 'flex', gap: 8})}>
            <Button variant="secondary" onPress={onDone}>
              Cancel
            </Button>
            {/* Not accent: the composer above has the page's accent button. */}
            <Button
              variant="primary"
              isDisabled={empty}
              isPending={save.isPending}
              onPress={submit}>
              Save
            </Button>
          </div>
        </div>
      </EditorFrame>
      {error && (
        <InlineAlert variant="negative">
          <Content>{error}</Content>
        </InlineAlert>
      )}
    </div>
  );
}

export interface DraftEditorProps {
  /** The text of a post that wasn't published. */
  body: string;
  /** Called with the edited text, to send it. */
  onSubmit: (body: string) => void;
  onCancel: () => void;
}

/** Editing a post that wasn't published, in place, before sending it again. */
export function DraftEditor({body: initialBody, onSubmit, onCancel}: DraftEditorProps) {
  const editorRef = useRef<LexicalEditor | null>(null);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();

  function submit() {
    const editor = editorRef.current;
    if (!editor) return;
    const {body, counts} = readBody(editor);
    const problem = bodyProblem(body, counts);
    if (problem) {
      setError(problem);
      return;
    }
    onSubmit(body);
  }

  return (
    <div className={style({display: 'flex', flexDirection: 'column', gap: 8})}>
      <EditorFrame
        label="Edit post"
        describedBy={hintId}
        editorRef={editorRef}
        initialBody={initialBody}
        autoFocus
        onSubmit={submit}
        onEmptyChange={setEmpty}>
        <div className={footer}>
          <span id={hintId} className={hint}>{`${shortcut('Enter')} to post`}</span>
          <div className={style({display: 'flex', gap: 8})}>
            <Button variant="secondary" onPress={onCancel}>
              Cancel
            </Button>
            <Button variant="primary" isDisabled={empty} onPress={submit}>
              Post
            </Button>
          </div>
        </div>
      </EditorFrame>
      {error && (
        <InlineAlert variant="negative">
          <Content>{error}</Content>
        </InlineAlert>
      )}
    </div>
  );
}

function EditorFrame({
  label,
  describedBy,
  editorRef,
  initialBody,
  autoFocus,
  onReady,
  onSubmit,
  onEmptyChange,
  children
}: {
  label: string;
  describedBy: string;
  editorRef: React.RefObject<LexicalEditor | null>;
  initialBody?: string;
  autoFocus?: boolean;
  /** Called once, with the editor, when it has its initial content. */
  onReady?: (editor: LexicalEditor) => void;
  onSubmit: () => void;
  onEmptyChange: (isEmpty: boolean) => void;
  children: ReactNode;
}) {
  const initialConfig = useMemo<InitialConfigType>(
    () => ({
      namespace: 'beacon-composer',
      theme: composerTheme,
      nodes: COMPOSER_NODES,
      onError: error => {
        throw error;
      },
      editorState:
        initialBody === undefined
          ? undefined
          : () => $importBeaconAst(parseBeaconMarkdown(initialBody))
    }),
    // The editor is set up once; later changes to the body don't reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  return (
    <LexicalComposer initialConfig={initialConfig}>
      <div className={frame}>
        <Toolbar />
        <div className={editorArea}>
          <RichTextPlugin
            contentEditable={
              <ContentEditable
                aria-label={label}
                aria-describedby={describedBy}
                aria-multiline
                // @ and # offer suggestions, in a listbox (see TypeaheadPlugin).
                aria-autocomplete="list"
                aria-haspopup="listbox"
                role="textbox"
                className={editable}
                aria-placeholder="Write a post…"
                placeholder={<div className={placeholder}>Write a post…</div>}
              />
            }
            ErrorBoundary={LexicalErrorBoundary}
          />
        </div>
        {children}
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
      <SubmitShortcutPlugin onSubmit={onSubmit} />
      <EditorRefPlugin editorRef={editorRef} />
      <OnChangePlugin
        ignoreSelectionChange
        onChange={state => onEmptyChange(isEmpty(state))}
      />
      {autoFocus && <AutoFocus />}
      {onReady && <ReadyPlugin onReady={onReady} />}
    </LexicalComposer>
  );
}

/**
 * Keeps only links Beacon renders (http, https and mailto), however they arrive: typed as
 * Markdown, pasted, or in a post being edited. Any other link gives way to its text.
 */
function SafeLinksPlugin() {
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
function FormatGuardPlugin() {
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

/** Control+Enter, or ⌘Enter on a Mac, submits, even while suggestions are open. */
function SubmitShortcutPlugin({onSubmit}: {onSubmit: () => void}) {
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
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return false;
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

function ReadyPlugin({onReady}: {onReady: (editor: LexicalEditor) => void}) {
  const [editor] = useLexicalComposerContext();
  const ready = useRef(onReady);
  useEffect(() => {
    ready.current(editor);
  }, [editor]);
  return null;
}

/** Puts the caret at the end of the text, for editing. */
function AutoFocus() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    editor.update(() => $getRoot().selectEnd(), {onUpdate: () => refocus(editor)});
  }, [editor]);
  return null;
}
