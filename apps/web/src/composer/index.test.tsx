import {act, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {design, groupRefOf} from '../test/fixtures';

/** How often the composer's chunk (the editor, with Lexical) has loaded; it waits for `ready`. */
const chunk = {loads: 0, ready: Promise.resolve()};
let idleCallbacks: IdleRequestCallback[] = [];

beforeEach(() => {
  chunk.loads = 0;
  chunk.ready = Promise.resolve();
  idleCallbacks = [];
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) =>
    idleCallbacks.push(callback)
  );
  vi.stubGlobal('cancelIdleCallback', () => {});
  // Each test starts on a page that hasn't loaded the composer yet.
  vi.resetModules();
  vi.doMock('./Composer', async importOriginal => {
    chunk.loads += 1;
    await chunk.ready;
    return importOriginal();
  });
});

/** Renders the home page's composer, and a button after it, from a fresh copy of the module. */
async function renderComposer() {
  const {PostComposer} = await import('./index');
  const {renderComponent} = await import('../test/renderComponent');
  return renderComponent(
    <>
      <PostComposer groups={[groupRefOf(design)]} />
      <button type="button">Elsewhere</button>
    </>
  );
}

const writeBox = () => screen.getByRole('textbox', {name: 'Write a post'});
const isEditor = (element: Element | null) => element?.getAttribute('contenteditable') === 'true';

/** Lets a new editor finish setting up: it would take focus by then. */
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 20)));

function becomeIdle() {
  act(() => {
    for (const callback of idleCallbacks.splice(0)) {
      callback({didTimeout: false, timeRemaining: () => 50});
    }
  });
}

describe('PostComposer', () => {
  it('waits until the browser is idle to load the editor', async () => {
    await renderComposer();

    expect(isEditor(writeBox())).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(chunk.loads).toBe(0);

    becomeIdle();

    await waitFor(() => expect(isEditor(writeBox())).toBe(true));
    expect(chunk.loads).toBe(1);
    // Nobody asked for it, so it doesn't take focus.
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it('loads the editor as soon as the pointer reaches it', async () => {
    const {user} = await renderComposer();

    await user.hover(writeBox());

    await waitFor(() => expect(isEditor(writeBox())).toBe(true));
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it('takes a keyboard user who reaches it into the editor', async () => {
    const {user} = await renderComposer();
    expect(chunk.loads).toBe(0);

    await user.tab();

    await waitFor(() => expect(isEditor(document.activeElement)).toBe(true));
    await user.keyboard('Hello');
    expect(writeBox().textContent).toBe('Hello');
  });

  it('leaves focus alone when the reader has moved on by the time it loads', async () => {
    let finishLoading = () => {};
    chunk.ready = new Promise<void>(resolve => {
      finishLoading = resolve;
    });
    const {user} = await renderComposer();

    await user.tab();
    await user.tab();
    finishLoading();

    await waitFor(() => expect(isEditor(writeBox())).toBe(true));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Elsewhere'}));
  });

  it('shows the editor straight away once it has loaded', async () => {
    const {PostComposer, preloadComposer} = await import('./index');
    const {renderComponent} = await import('../test/renderComponent');
    await preloadComposer();

    renderComponent(<PostComposer groups={[groupRefOf(design)]} />);

    expect(isEditor(writeBox())).toBe(true);
  });
});
