import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {lazy, type ReactNode, Suspense} from 'react';
import type {DraftEditorProps, PostComposerProps, PostEditorProps} from './Composer';

// The composer and Lexical load on first use, in their own chunks, so pages without a composer
// (and the first load of any page) don't carry them.

const loadComposer = () => import('./Composer');

const LazyPostComposer = lazy(() =>
  loadComposer().then(module => ({default: module.PostComposer}))
);
const LazyPostEditor = lazy(() => loadComposer().then(module => ({default: module.PostEditor})));
const LazyDraftEditor = lazy(() => loadComposer().then(module => ({default: module.DraftEditor})));

/** Loads the composer's chunk now, e.g. so tests don't wait for it. */
export function preloadComposer(): Promise<unknown> {
  return loadComposer();
}

const placeholder = style({
  height: 168,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-300',
  borderRadius: 'lg',
  backgroundColor: 'gray-50'
});

/** Takes the composer's place, at its size, while its chunk loads. */
function ComposerPlaceholder({label}: {label: string}) {
  return <div role="status" aria-label={label} className={placeholder} />;
}

function Loading({label, children}: {label: string; children: ReactNode}) {
  return <Suspense fallback={<ComposerPlaceholder label={label} />}>{children}</Suspense>;
}

/** Writing a new post. See composer/Composer.tsx. */
export function PostComposer(props: PostComposerProps) {
  return (
    <Loading label="Loading the editor">
      <LazyPostComposer {...props} />
    </Loading>
  );
}

/** Editing a post in place. See composer/Composer.tsx. */
export function PostEditor(props: PostEditorProps) {
  return (
    <Loading label="Loading the editor">
      <LazyPostEditor {...props} />
    </Loading>
  );
}

/** Editing a post that wasn't published. See composer/Composer.tsx. */
export function DraftEditor(props: DraftEditorProps) {
  return (
    <Loading label="Loading the editor">
      <LazyDraftEditor {...props} />
    </Loading>
  );
}
