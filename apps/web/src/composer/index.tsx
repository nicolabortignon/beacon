import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {
  lazy,
  type ReactNode,
  type Ref,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState
} from 'react';
import type {DraftEditorProps, PostComposerProps, PostEditorProps} from './Composer';

// The composer and Lexical load in their own chunks, so pages without a composer (and the first
// load of any page) don't carry them: a new post's editor once the browser is idle, or as soon as
// someone reaches for it; an editor for an existing post when someone asks to edit it.

type ComposerModule = typeof import('./Composer');

/** The composer's module, once it has loaded. */
let loaded: ComposerModule | undefined;

const loadComposer = () =>
  import('./Composer').then(module => {
    loaded = module;
    return module;
  });

const LazyPostEditor = lazy(() => loadComposer().then(module => ({default: module.PostEditor})));
const LazyDraftEditor = lazy(() => loadComposer().then(module => ({default: module.DraftEditor})));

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

function Loading({label, children}: {label: string; children: ReactNode}) {
  return <Suspense fallback={<ComposerPlaceholder label={label} />}>{children}</Suspense>;
}

const standInStyle = style({
  boxSizing: 'border-box',
  height: 168,
  padding: 12,
  // Where the editor's own placeholder sits, below its toolbar.
  paddingTop: 56,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-300',
  borderRadius: 'lg',
  backgroundColor: 'layer-2',
  font: 'body',
  color: 'gray-600',
  cursor: 'text',
  outlineStyle: {default: 'none', ':focus-visible': 'solid'},
  outlineWidth: 2,
  outlineOffset: 2,
  outlineColor: 'focus-ring'
});

/**
 * The new post's editor, before it has loaded: it looks like an empty one, and asks for the real
 * one when the pointer reaches it or it gets focus.
 */
function ComposerStandIn({ref, onWake}: {ref: Ref<HTMLDivElement>; onWake: () => void}) {
  return (
    <section aria-label="New post">
      <div
        ref={ref}
        role="textbox"
        aria-label="Write a post"
        aria-multiline
        aria-placeholder="Write a post…"
        tabIndex={0}
        className={standInStyle}
        onPointerEnter={onWake}
        onPointerDown={onWake}
        onFocus={onWake}>
        <span aria-hidden>Write a post…</span>
      </div>
    </section>
  );
}

/**
 * Writing a new post. See composer/Composer.tsx.
 *
 * A page with a composer opens without it, and loads it when the browser is idle, or at once when
 * the pointer reaches it or someone tabs to it. Until then a stand-in takes its place; focus on
 * the stand-in moves into the editor when it appears.
 */
export function PostComposer(props: PostComposerProps) {
  const [composer, setComposer] = useState(loaded);
  const [autoFocus, setAutoFocus] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const standIn = useRef<HTMLDivElement>(null);
  const waking = useRef(false);

  const wake = useCallback(() => {
    if (waking.current) return;
    waking.current = true;
    loadComposer().then(module => {
      setAutoFocus(standIn.current !== null && standIn.current === document.activeElement);
      setComposer(module);
    }, setFailure);
  }, []);

  useEffect(() => (composer ? undefined : whenIdle(wake)), [composer, wake]);

  // As a lazy component would: the page's error boundary explains.
  if (failure) throw failure;
  if (!composer) return <ComposerStandIn ref={standIn} onWake={wake} />;
  return <composer.PostComposer {...props} autoFocus={autoFocus} />;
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
