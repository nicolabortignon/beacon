import type {GroupRef} from '@beacon/core';
import {Button, Content, Heading, InlineAlert, Picker, PickerItem, Text} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {type ReactNode, type Ref, useCallback, useEffect, useId, useRef, useState} from 'react';
import {PrivacyIcon} from '../groups/privacy';
import {setupStatusQuery} from '../lib/session';
import {AttachButtonPlaceholder} from './attachments/AttachButton';
import type {DraftEditorProps, PostEditorProps} from './Composer';
import {editorArea, frame, NewPostFooter, toolbar} from './frame';

// The editor and Lexical load in their own chunk, so pages without one (and the first load of any
// page) don't carry them. A new post's editor loads once the browser is idle, or as soon as
// someone reaches for it; meanwhile a stand-in takes its place, and takes what's typed. An editor
// for an existing post loads when someone asks to edit it.

type ComposerModule = typeof import('./Composer');

/** The composer's module, once it has loaded. */
let loaded: ComposerModule | undefined;

const loadComposer = () =>
  import('./Composer').then(module => {
    loaded = module;
    return module;
  });

/** Loads the composer's chunk now, e.g. so tests don't wait for it. */
export function preloadComposer(): Promise<unknown> {
  return loadComposer();
}

/** Calls `callback` when the browser has a moment, or after a second where it can't say. */
function whenIdle(callback: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(callback, {timeout: 3000});
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(callback, 1000);
  return () => clearTimeout(handle);
}

/** Where the editor would be, when its chunk couldn't be loaded (offline, or a new release). */
function LoadFailure({onRetry, children}: {onRetry: () => void; children?: ReactNode}) {
  return (
    <InlineAlert variant="negative">
      <Heading>The editor couldn’t load</Heading>
      <Content>
        Check your connection, then try again. If it keeps happening, reload the page.{' '}
        <span className={style({display: 'inline-flex', gap: 8})}>
          <Button variant="secondary" onPress={onRetry}>
            Try again
          </Button>
          {children}
        </span>
      </Content>
    </InlineAlert>
  );
}

const sectionStyle = style({display: 'flex', flexDirection: 'column', gap: 8});

const typing = style({
  display: 'block',
  boxSizing: 'border-box',
  width: 'full',
  // The editor's height: 96 of text area and 12 of padding above and below.
  minHeight: 120,
  maxHeight: 504,
  padding: 12,
  margin: 0,
  borderStyle: 'none',
  backgroundColor: 'transparent',
  outlineStyle: 'none',
  font: 'body',
  color: 'body'
});

export interface PostComposerProps {
  /** Where the post can go: one group (a group's page), or a choice (the home feed). */
  groups: GroupRef[];
  /** Offer `groups` in a picker. */
  showPicker?: boolean;
}

/**
 * Writing a new post. The choice of group is here, so it's there from the start, in its place;
 * the editor below it (see composer/Composer.tsx) loads when the browser is idle, or at once when
 * the pointer reaches it or someone tabs to it. Until then a plain text box with the editor's look
 * takes its place: what's typed in it carries on in the editor, and so does focus.
 */
export function PostComposer({groups, showPicker = false}: PostComposerProps) {
  const [groupId, setGroupId] = useState<string | null>(
    groups.length === 1 ? (groups[0]?.id ?? null) : null
  );
  // Posting without a group says so on the picker, as its error, and focus goes there.
  const [isGroupMissing, setGroupMissing] = useState(false);
  const picker = useRef<{focus(): void; UNSAFE_getDOMNode(): HTMLButtonElement | null}>(null);
  const group = groups.find(candidate => candidate.id === groupId) ?? null;
  const askForGroup = useCallback(() => {
    setGroupMissing(true);
    picker.current?.focus();
  }, []);
  return (
    <section aria-label="New post" className={sectionStyle}>
      {showPicker && (
        <Picker
          ref={picker}
          label="Post in"
          placeholder="Choose a group"
          items={groups}
          selectedKey={groupId}
          onSelectionChange={key => {
            setGroupId(key === null ? null : String(key));
            setGroupMissing(false);
          }}
          isInvalid={isGroupMissing && group === null}
          errorMessage="Choose a group to post in."
          styles={style({width: 'full', maxWidth: 320})}>
          {item => (
            <PickerItem id={item.id} textValue={item.name}>
              <PrivacyIcon privacy={item.privacy} />
              <Text>{item.name}</Text>
            </PickerItem>
          )}
        </Picker>
      )}
      <NewPostEditor group={group} onNoGroup={showPicker ? askForGroup : undefined} />
    </section>
  );
}

/** The editor, or its stand-in until the editor has loaded. */
function NewPostEditor({group, onNoGroup}: {group: GroupRef | null; onNoGroup?: () => void}) {
  const [composer, setComposer] = useState(loaded);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState('');
  const [autoFocus, setAutoFocus] = useState(false);
  const textBox = useRef<HTMLTextAreaElement>(null);
  const loading = useRef(false);

  const load = useCallback(() => {
    if (loading.current) return;
    loading.current = true;
    loadComposer().then(
      module => {
        // Focus follows into the editor only if it's still in the text box.
        setAutoFocus(textBox.current !== null && textBox.current === document.activeElement);
        setComposer(module);
      },
      () => {
        loading.current = false;
        setFailed(true);
      }
    );
  }, []);

  useEffect(() => (composer || failed ? undefined : whenIdle(load)), [composer, failed, load]);

  if (composer) {
    return (
      <composer.NewPostFrame
        group={group}
        initialText={text}
        autoFocus={autoFocus}
        onNoGroup={onNoGroup}
      />
    );
  }
  return (
    <>
      <EditorStandIn
        ref={textBox}
        group={group}
        text={text}
        onTextChange={setText}
        onReach={failed ? undefined : load}
      />
      {failed && (
        <LoadFailure
          onRetry={() => {
            setFailed(false);
            load();
          }}
        />
      )}
    </>
  );
}

/**
 * The new post's editor before it has loaded: its frame, with a plain text box in place of the
 * editor, which asks for the real one when the pointer reaches it or it gets focus.
 */
function EditorStandIn({
  ref,
  group,
  text,
  onTextChange,
  onReach
}: {
  ref: Ref<HTMLTextAreaElement>;
  group: GroupRef | null;
  text: string;
  onTextChange: (text: string) => void;
  onReach: (() => void) | undefined;
}) {
  const orgName = useQuery(setupStatusQuery).data?.orgName;
  const audienceId = useId();
  const hintId = useId();
  return (
    <div className={frame} onPointerEnter={onReach} onPointerDown={onReach}>
      {/* The toolbar's place, at its height. */}
      <div className={toolbar} aria-hidden>
        <div className={style({height: 24})} />
      </div>
      <div className={editorArea}>
        <textarea
          ref={ref}
          aria-label="Write a post"
          aria-describedby={`${audienceId} ${hintId}`}
          placeholder="Write a post…"
          className={typing}
          style={{resize: 'none'}}
          value={text}
          onChange={event => onTextChange(event.target.value)}
          onFocus={onReach}
        />
      </div>
      <NewPostFooter
        group={group}
        orgName={orgName}
        audienceId={audienceId}
        hintId={hintId}
        isPostDisabled
        // The attach button's place, so nothing moves when the editor arrives.
        actions={<AttachButtonPlaceholder />}
        onPost={() => {}}
      />
    </div>
  );
}

/** The composer's module, loaded now; with a way to try again if that fails. */
function useComposer() {
  const [composer, setComposer] = useState(loaded);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (composer) return;
    let current = true;
    loadComposer().then(
      module => current && setComposer(module),
      () => current && setFailed(true)
    );
    return () => {
      current = false;
    };
  }, [composer, attempt]);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt(previous => previous + 1);
  }, []);
  return {composer, failed, retry};
}

const placeholder = style({
  height: 168,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-300',
  borderRadius: 'lg',
  backgroundColor: 'gray-50'
});

/** Takes an editor's place, at its size, while its chunk loads. */
function ComposerPlaceholder({label}: {label: string}) {
  return <div role="status" aria-label={label} className={placeholder} />;
}

/** Editing a post in place. See composer/Composer.tsx. */
export function PostEditor(props: PostEditorProps) {
  const {composer, failed, retry} = useComposer();
  if (composer) return <composer.PostEditor {...props} />;
  if (failed) {
    return (
      <LoadFailure onRetry={retry}>
        <Button variant="secondary" fillStyle="outline" onPress={props.onDone}>
          Cancel
        </Button>
      </LoadFailure>
    );
  }
  return <ComposerPlaceholder label="Loading the editor" />;
}

/** Editing a post that wasn't published. See composer/Composer.tsx. */
export function DraftEditor(props: DraftEditorProps) {
  const {composer, failed, retry} = useComposer();
  if (composer) return <composer.DraftEditor {...props} />;
  if (failed) {
    return (
      <LoadFailure onRetry={retry}>
        <Button variant="secondary" fillStyle="outline" onPress={props.onCancel}>
          Cancel
        </Button>
      </LoadFailure>
    );
  }
  return <ComposerPlaceholder label="Loading the editor" />;
}
