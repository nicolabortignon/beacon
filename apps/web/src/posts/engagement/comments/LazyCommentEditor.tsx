import {Button, Content, Heading, InlineAlert} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useEffect, useState} from 'react';
import type {CommentEditorProps} from './CommentEditor';

// The comment editor loads with Lexical, in its own chunk (shared with the post composer's), so a
// feed doesn't carry it until someone opens a post's comments.

type EditorModule = typeof import('./CommentEditor');

let loaded: EditorModule | undefined;

const loadEditor = () =>
  import('./CommentEditor').then(module => {
    loaded = module;
    return module;
  });

/** Loads the comment editor now, e.g. so tests don't wait for it. */
export function preloadCommentEditor(): Promise<unknown> {
  return loadEditor();
}

const placeholder = style({
  height: 80,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-300',
  borderRadius: 'lg',
  backgroundColor: 'gray-50'
});

/** The comment editor (see CommentEditor.tsx), once it has loaded. */
export function LazyCommentEditor(props: CommentEditorProps) {
  const [module, setModule] = useState(loaded);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (module) return;
    let current = true;
    loadEditor().then(
      next => current && setModule(next),
      () => current && setFailed(true)
    );
    return () => {
      current = false;
    };
  }, [module, attempt]);

  if (module) return <module.CommentEditor {...props} />;
  if (failed) {
    return (
      <InlineAlert variant="negative">
        <Heading>The editor couldn’t load</Heading>
        <Content>
          Check your connection, then try again.{' '}
          <Button
            variant="secondary"
            onPress={() => {
              setFailed(false);
              setAttempt(previous => previous + 1);
            }}>
            Try again
          </Button>
        </Content>
      </InlineAlert>
    );
  }
  // Only the editor's outline while it loads, in a moment: nothing for screen readers to hear.
  return <div aria-hidden="true" className={placeholder} />;
}
