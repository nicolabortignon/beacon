import {
  extractBeaconMarkdown,
  type GroupRef,
  parseBeaconMarkdown,
  POST_LIMITS,
  type Post,
  type UpdatePostRequest
} from '@beacon/core';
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
import {Button, Content, InlineAlert} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {$createHeadingNode, HeadingNode} from '@lexical/rich-text';
import {
  $createParagraphNode,
  $createTextNode,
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
import {errorMessage} from '../lib/errors';
import {formatWait} from '../lib/format';
import {problemOf} from '../lib/http';
import {userSummaryOf} from '../lib/people';
import {postsApi, storePost} from '../lib/posts';
import {setupStatusQuery, useCurrentUser} from '../lib/session';
import {toast} from '../lib/toast';
import {sendNewPost} from '../lib/unsent';
import {AttachButton} from './attachments/AttachButton';
import {LeaveGuard} from './attachments/LeaveGuard';
import {ComposerMediaPanel} from './attachments/ComposerMediaPanel';
import {type ComposerMedia, useComposerMedia} from './attachments/useComposerMedia';
import {dropTarget} from './attachments/useFileDrop';
import {
  editable,
  editorArea,
  footer,
  frame,
  hint,
  NewPostFooter,
  placeholder,
  shortcut
} from './frame';
import {$importBeaconAst} from './importAst';
import {$countMentionsAndHashtags, $exportBody, BEACON_TRANSFORMERS} from './markdown';
import {COMPOSER_NODES} from './nodes';
import {composerTheme} from './theme';
import {isAllowedUrl, refocus, Toolbar} from './Toolbar';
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








/**
 * Why a body can't be sent as it is, or null. Mirrors the server's limits, and its words where it
 * has them. A post with attachments may have no text (`allowsEmpty`).
 */
export function bodyProblem(
  body: string,
  {mentions, hashtags}: {mentions: number; hashtags: number},
  {allowsEmpty = false}: {allowsEmpty?: boolean} = {}
): string | null {
  if (body === '') return allowsEmpty ? null : 'Write something first.';
  const length = [...body].length;
  if (length > POST_LIMITS.maxLength) {
    return (
      `Posts can be up to ${POST_LIMITS.maxLength.toLocaleString('en-GB')} characters; ` +
      `this one has ${length.toLocaleString('en-GB')}.`
    );
  }
  const {tooDeep, ambiguousIndentLine} = extractBeaconMarkdown(body);
  // Readers' apps would hide what's past the limit, so the server refuses such a post.
  if (tooDeep) {
    return 'Lists and quotes can nest at most 19 levels deep.';
  }
  // Readers' apps could show the line as code and hide or reshape what follows; the server refuses
  // it too, and flags a few more lines than this.
  if (ambiguousIndentLine !== null) {
    return (
      `Line ${ambiguousIndentLine} has extra spaces before a list or quote marker, ` +
      `so it can't be shown reliably. Remove them.`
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

/** Said when posting or saving while an upload has failed. */
const FAILED_UPLOADS = 'Some files weren’t uploaded. Try them again or remove them.';

/** The message for an edit the server refused. */
function editError(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.code === 'rate_limited') {
    return `You’re editing quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`;
  }
  const fields = problem?.fieldErrors ?? {};
  const field =
    fields.body ?? Object.entries(fields).find(([name]) => name.startsWith('attachments'))?.[1];
  if (problem?.code === 'validation_failed' && field) return field;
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

export interface NewPostFrameProps {
  /** Where the post goes, once chosen. */
  group: GroupRef | null;
  /** Text typed before the editor loaded, to carry on from. */
  initialText?: string;
  /** Put the caret in the editor, at the end, when it appears: focus was waiting for it. */
  autoFocus?: boolean;
}

/**
 * Writing a new post, in the group chosen around it (see index.tsx): a WYSIWYG editor with
 * Markdown shortcuts, mentions and hashtags, saying who will see the post. Control+Enter (⌘Enter
 * on a Mac) posts. The post shows in the feeds at once, and the editor is free for the next one;
 * if the server refuses it, it stays in the feeds as "Not posted", with the reason, to send again,
 * edit or discard (see lib/unsent.ts).
 */
export function NewPostFrame({group, initialText, autoFocus}: NewPostFrameProps) {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  const orgName = useQuery(setupStatusQuery).data?.orgName;
  const editorRef = useRef<LexicalEditor | null>(null);
  const [empty, setEmpty] = useState(!initialText?.trim());
  const [error, setError] = useState<string | null>(null);
  // B4a's poll builder: a post has a poll or attachments, never both (pass `poll !== null`).
  const media = useComposerMedia({hasPoll: false});
  const [waitingToPost, setWaitingToPost] = useState(false);
  const audienceId = useId();
  const hintId = useId();
  // Choosing another group answers "Choose a group to post in."
  const groupId = group?.id;
  useEffect(() => setError(null), [groupId]);

  function submit() {
    const editor = editorRef.current;
    if (!editor || !me) {
      // Signed out meanwhile: the post can't go.
      setWaitingToPost(false);
      return;
    }
    const {attachments} = media;
    const {body, counts} = readBody(editor);
    const problem = attachments.hasFailed
      ? FAILED_UPLOADS
      : bodyProblem(body, counts, {allowsEmpty: attachments.items.length > 0});
    if (problem || !group) {
      setWaitingToPost(false);
      setError(problem ?? 'Choose a group to post in.');
      return;
    }
    setError(null);
    if (attachments.isUploading) {
      // It goes once the files are there (see below).
      if (!waitingToPost) media.announce('Your post will go once your files have uploaded.');
      setWaitingToPost(true);
      return;
    }
    setWaitingToPost(false);
    editor.update(() => $getRoot().clear().append($createParagraphNode()));
    void sendNewPost(queryClient, {
      group,
      author: userSummaryOf(me),
      body,
      attachments: attachments.attachments(),
      ...media.linkPreview.field(body)
    });
    media.reset();
  }

  // A post waiting for its files goes when the last one has uploaded, or says why it can't.
  const isUploading = media.attachments.isUploading;
  useEffect(() => {
    if (waitingToPost && !isUploading) submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingToPost, isUploading]);

  return (
    <>
      <EditorFrame
        label="Write a post"
        describedBy={`${audienceId} ${hintId}`}
        editorRef={editorRef}
        initialText={initialText}
        autoFocus={autoFocus}
        media={media}
        onSubmit={submit}
        onEmptyChange={setEmpty}>
        <NewPostFooter
          group={group}
          orgName={orgName}
          audienceId={audienceId}
          hintId={hintId}
          isPostDisabled={empty && media.attachments.items.length === 0}
          isPostPending={waitingToPost}
          actions={<AttachButton media={media} />}
          onPost={submit}
        />
      </EditorFrame>
      {error && (
        <InlineAlert variant="negative">
          <Content>{error}</Content>
        </InlineAlert>
      )}
      <LeaveGuard
        what="post"
        when={waitingToPost}
        hasFailed={error !== null}
        onLeave={() => {
          // Together, so the post doesn't go once nothing is uploading.
          setWaitingToPost(false);
          return media.attachments.abandon();
        }}
      />
    </>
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
  const media = useComposerMedia({
    hasPoll: post.poll !== null,
    edit: {body: post.body, attachments: post.attachments, linkPreview: post.linkPreview}
  });
  const [waitingToSave, setWaitingToSave] = useState(false);
  // Saving once a wait for files is over: a question asked during the wait waits for the save.
  const [savingAfterWait, setSavingAfterWait] = useState(false);
  const hintId = useId();
  const save = useMutation({
    mutationFn: (request: UpdatePostRequest) => postsApi.edit(post.id, request),
    onSuccess: updated => {
      setSavingAfterWait(false);
      storePost(queryClient, updated);
      toast('positive', 'Post updated.');
      onDone();
    },
    onError: reason => {
      setSavingAfterWait(false);
      setError(`Your changes weren’t saved. ${editError(reason)}`);
    }
  });

  function submit() {
    const editor = editorRef.current;
    if (!editor || save.isPending) return;
    const {attachments} = media;
    const {body, counts} = readBody(editor);
    const problem = attachments.hasFailed
      ? FAILED_UPLOADS
      : bodyProblem(body, counts, {allowsEmpty: attachments.items.length > 0});
    if (problem) {
      setWaitingToSave(false);
      setError(problem);
      return;
    }
    setError(null);
    if (attachments.isUploading) {
      if (!waitingToSave) {
        media.announce('Your changes will be saved once your files have uploaded.');
      }
      setWaitingToSave(true);
      return;
    }
    setWaitingToSave(false);
    const request: UpdatePostRequest = {
      ...(body === unchanged.current || body === post.body ? {} : {body}),
      ...(attachments.isChanged ? {attachments: attachments.inputs()} : {}),
      ...media.linkPreview.field(body)
    };
    if (Object.keys(request).length === 0) {
      onDone();
      return;
    }
    setSavingAfterWait(waitingToSave);
    save.mutate(request);
  }

  // Saving waits for files being uploaded, as posting does.
  const isUploading = media.attachments.isUploading;
  useEffect(() => {
    if (waitingToSave && !isUploading) submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingToSave, isUploading]);

  return (
    <div className={style({display: 'flex', flexDirection: 'column', gap: 8})}>
      <EditorFrame
        label="Edit post"
        describedBy={hintId}
        editorRef={editorRef}
        initialBody={post.body}
        autoFocus
        media={media}
        onReady={editor => {
          unchanged.current = readBody(editor).body;
        }}
        onSubmit={submit}
        onEmptyChange={setEmpty}>
        <div className={footer}>
          <span id={hintId} className={hint}>{`${shortcut('Enter')} to save`}</span>
          <div className={style({display: 'flex', alignItems: 'center', gap: 8})}>
            <AttachButton media={media} />
            <Button
              variant="secondary"
              onPress={() => {
                // New uploads would otherwise wait a day on the server for a post.
                void media.attachments.abandon();
                onDone();
              }}>
              Cancel
            </Button>
            {/* Not accent: the composer above has the page's accent button. */}
            <Button
              variant="primary"
              isDisabled={empty && media.attachments.items.length === 0}
              isPending={save.isPending || waitingToSave}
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
      <LeaveGuard
        what="changes"
        when={waitingToSave}
        settling={savingAfterWait}
        hasFailed={error !== null}
        onLeave={() => {
          // Together, so the changes aren't saved once nothing is uploading.
          setWaitingToSave(false);
          // A save under way is attaching the uploads: they stay.
          return save.isPending ? undefined : media.attachments.abandon();
        }}
      />
    </div>
  );
}

export interface DraftEditorProps {
  /** The text of a post that wasn't published. */
  body: string;
  /** It has attachments, so it may have no text. */
  allowsEmpty?: boolean;
  /** Called with the edited text, to send it. */
  onSubmit: (body: string) => void;
  onCancel: () => void;
}

/** Editing a post that wasn't published, in place, before sending it again. */
export function DraftEditor({
  body: initialBody,
  allowsEmpty = false,
  onSubmit,
  onCancel
}: DraftEditorProps) {
  const editorRef = useRef<LexicalEditor | null>(null);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();

  function submit() {
    const editor = editorRef.current;
    if (!editor) return;
    const {body, counts} = readBody(editor);
    const problem = bodyProblem(body, counts, {allowsEmpty});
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
            <Button variant="primary" isDisabled={empty && !allowsEmpty} onPress={submit}>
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

/** Plain text as the editor's content: a paragraph for each line, nothing read as Markdown. */
function $importPlainText(text: string): void {
  const root = $getRoot().clear();
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const paragraph = $createParagraphNode();
    if (line !== '') paragraph.append($createTextNode(line));
    root.append(paragraph);
  }
}

function EditorFrame({
  label,
  describedBy,
  editorRef,
  initialBody,
  initialText,
  autoFocus,
  media,
  onReady,
  onSubmit,
  onEmptyChange,
  children
}: {
  label: string;
  describedBy: string;
  editorRef: React.RefObject<LexicalEditor | null>;
  /** Attachments and the link preview, for posts that can have them. */
  media?: ComposerMedia;
  /** A post's Beacon Markdown, to edit. */
  initialBody?: string;
  /** Plain text to start from (typed before the editor loaded). */
  initialText?: string;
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
        initialBody !== undefined
          ? () => $importBeaconAst(parseBeaconMarkdown(initialBody))
          : initialText
            ? () => $importPlainText(initialText)
            : undefined
    }),
    // The editor is set up once; later changes to the body don't reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  return (
    <LexicalComposer initialConfig={initialConfig}>
      <div
        className={media?.drop.isDropTarget ? `${frame} ${dropTarget}` : frame}
        {...media?.drop.dropProps}>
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
        {media && <ComposerMediaPanel media={media} />}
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
