import {act, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {design, groupRefOf, leadership} from '../test/fixtures';

// Each test loads the composer afresh (vi.resetModules, below). The first load also prepares every
// module it takes, S2's and Lexical's too: over a second on an idle machine, and past the first
// test's five seconds on a busy one. So it happens here, before any test; each test's fresh copy
// then only runs the modules again.
await Promise.all([import('./index'), import('./Composer'), import('../test/renderComponent')]);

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

/**
 * Waiting for the editor to appear: each test loads its chunk afresh (Lexical and all), which can
 * take more than a second while other test files run.
 */
const editorLoads = {timeout: 5000};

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

    await waitFor(() => expect(isEditor(writeBox())).toBe(true), editorLoads);
    expect(chunk.loads).toBe(1);
    // Nobody asked for it, so it doesn't take focus.
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it('holds the attach button’s place until the editor loads, so the footer doesn’t move', async () => {
    await renderComposer();
    const attach = () => screen.getByRole('button', {name: 'Attach images or files'});

    expect(attach()).toHaveProperty('disabled', true);

    becomeIdle();

    await waitFor(() => expect(isEditor(writeBox())).toBe(true), editorLoads);
    expect(attach()).toHaveProperty('disabled', false);
  });

  it('loads the editor as soon as the pointer reaches it', async () => {
    const {user} = await renderComposer();

    await user.hover(writeBox());

    await waitFor(() => expect(isEditor(writeBox())).toBe(true), editorLoads);
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it('takes a keyboard user who reaches it into the editor', async () => {
    const {user} = await renderComposer();
    expect(chunk.loads).toBe(0);

    await user.tab();

    await waitFor(() => expect(isEditor(document.activeElement)).toBe(true), editorLoads);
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

    await waitFor(() => expect(isEditor(writeBox())).toBe(true), editorLoads);
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Elsewhere'}));
  });

  it('keeps what’s typed or pasted before the editor loads, and carries on from it', async () => {
    let finishLoading = () => {};
    chunk.ready = new Promise<void>(resolve => {
      finishLoading = resolve;
    });
    const {user} = await renderComposer();

    await user.click(writeBox());
    await user.keyboard('Hello');
    await user.paste(' world');
    finishLoading();

    await waitFor(() => expect(isEditor(document.activeElement)).toBe(true), editorLoads);
    await user.keyboard('!');
    expect(writeBox().textContent).toBe('Hello world!');
  });

  it('offers the choice of group before the editor loads, first, and keeps it', async () => {
    let finishLoading = () => {};
    chunk.ready = new Promise<void>(resolve => {
      finishLoading = resolve;
    });
    const {PostComposer} = await import('./index');
    const {renderComponent} = await import('../test/renderComponent');
    const {user} = renderComponent(
      <PostComposer groups={[groupRefOf(design), groupRefOf(leadership)]} showPicker />
    );

    const picker = screen.getByRole('button', {name: /Post in/});
    await user.tab();
    expect(document.activeElement).toBe(picker);
    await user.tab();
    expect(document.activeElement).toBe(writeBox());
    await user.click(picker);
    await user.click(await screen.findByRole('option', {name: 'Leadership'}));
    finishLoading();

    await waitFor(() => expect(isEditor(writeBox())).toBe(true), editorLoads);
    expect(
      screen.getByText(
        'Only members of Leadership and your organisation’s owners and admins can see this post.'
      )
    ).toBeDefined();
  });

  it('says so in place when the editor can’t load, and tries again when asked', async () => {
    let attempts = 0;
    vi.doMock('./Composer', async importOriginal => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('Failed to fetch dynamically imported module');
      return importOriginal();
    });
    const {user} = await renderComposer();

    await user.click(writeBox());
    await user.keyboard('Draft');

    expect(await screen.findByRole('heading', {name: 'The editor couldn’t load'})).toBeDefined();
    // After a new release, only a reload brings the editor.
    expect(screen.getByText(/try again\. If it keeps happening, reload the page\./)).toBeDefined();
    expect(screen.getByRole('button', {name: 'Elsewhere'})).toBeDefined();
    expect(writeBox()).toHaveProperty('value', 'Draft');

    await user.click(screen.getByRole('button', {name: 'Try again'}));

    await waitFor(() => expect(isEditor(writeBox())).toBe(true), editorLoads);
    expect(writeBox().textContent).toBe('Draft');
    expect(screen.queryByRole('heading', {name: 'The editor couldn’t load'})).toBeNull();
  });

  it('shows the editor straight away once it has loaded', async () => {
    const {PostComposer, preloadComposer} = await import('./index');
    const {renderComponent} = await import('../test/renderComponent');
    await preloadComposer();

    renderComponent(<PostComposer groups={[groupRefOf(design)]} />);

    expect(isEditor(writeBox())).toBe(true);
  });
});
