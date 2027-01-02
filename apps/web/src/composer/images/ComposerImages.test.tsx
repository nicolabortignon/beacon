import type {Post} from '@beacon/core';
import {act, fireEvent, renderHook, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {lastAnnouncement} from '../../test/announcements';
import {design, groupRefOf, owner, postFixture, summaryOf} from '../../test/fixtures';
import {
  fileFixture,
  imageFixture,
  linkPreviewFixture,
  localFile,
  stubObjectUrls,
  uploadOf
} from '../../test/mediaFixtures';
import {json, type MockRequest, noContent} from '../../test/mockApi';
import {type MockXhr, mockXhr} from '../../test/mockXhr';
import {renderComponent} from '../../test/renderComponent';
import {DraftEditor, PostEditor} from '../Composer';
import {PostComposer, preloadComposer} from '../index';

// Images placed in a post's text, in the web composer (Mirfak): inserting them (the toolbar's
// button, pasting, dropping), their uploads, alt text and removal, and what's sent.

await preloadComposer();

const CREATE = 'POST /api/v1/groups/:id/posts';
const EDIT = 'PATCH /api/v1/posts/:id';
const DELETE = 'DELETE /api/v1/uploads/:id';
const PREVIEW = 'POST /api/v1/link-previews';
const sendShortcut = '{Control>}{Enter}{/Control}';

function created({body}: MockRequest): Response {
  return json(
    postFixture(50, {
      body: (body as {body: string}).body,
      author: summaryOf(owner),
      group: groupRefOf(design),
      viewer: {canEdit: true, canDelete: true}
    }),
    {status: 201}
  );
}

let xhr: MockXhr;
beforeEach(() => {
  xhr = mockXhr();
  stubObjectUrls();
  // Lexical tells drops and pastes apart by their classes, which jsdom lacks.
  vi.stubGlobal('ClipboardEvent', class ClipboardEvent extends Event {});
  vi.stubGlobal('DragEvent', class DragEvent extends Event {});
});

function renderComposer() {
  const rendered = renderComponent(<PostComposer groups={[groupRefOf(design)]} />, {
    routes: {
      [CREATE]: created,
      [DELETE]: () => noContent(),
      [PREVIEW]: () => json({preview: linkPreviewFixture()})
    }
  });
  return {...rendered, editor: () => screen.findByRole('textbox', {name: 'Write a post'})};
}

/** The toolbar's file picker, behind Insert image. */
function imagePicker(): HTMLInputElement {
  const input = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]')).find(
    candidate => candidate.accept.startsWith('image/')
  );
  if (!input) throw new Error('No image picker');
  return input;
}

function answerUploads(files: File[], from = 1) {
  files.forEach((file, index) => {
    const request = xhr.pending().find(candidate => candidate.file?.name === file.name);
    if (!request) throw new Error(`${file.name} isn't being uploaded`);
    request.respond(201, uploadOf(file, from + index));
  });
}

const announced = (message: string) => waitFor(() => expect(lastAnnouncement()).toBe(message));
const image = (name: string) => screen.getByRole('group', {name});
const images = () => screen.queryAllByRole('group', {name: /^Image/});
const trayItems = () => screen.queryByRole('list', {name: 'Attachments'});
/** The server's record of the `n`th upload of `file`. */
const idOf = (file: File, n = 1) => uploadOf(file, n).id;

/** A new post with "Before" typed, then `files` inserted with the toolbar's button. */
async function insertAfterText(files: File[]) {
  const rendered = renderComposer();
  const box = await rendered.editor();
  await rendered.user.click(box);
  await rendered.user.keyboard('Before');
  await rendered.user.upload(imagePicker(), files);
  await waitFor(() => expect(images()).toHaveLength(files.length));
  return {...rendered, box};
}

describe('images in a new post’s text', () => {
  it('inserts picked images at the caret, each on its own line, and posts them in the text', async () => {
    const photo = localFile('office.png', 'image/png', 4000);
    const {api, user, box} = await insertAfterText([photo]);

    // Images only, several at a time, from the toolbar's last button.
    expect(screen.getByRole('button', {name: 'Insert image'})).toBeDefined();
    expect(imagePicker().accept).toBe('image/jpeg,image/png,image/gif,image/webp');
    expect(imagePicker().multiple).toBe(true);
    // Uploading as an attachment, shown in the text from the reader's own copy, not in the tray.
    expect(xhr.latest().file?.name).toBe('office.png');
    const placed = image('Image without alt text');
    expect(placed.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/);
    xhr.latest().progress(1000, 4000);
    await waitFor(() =>
      expect(
        within(placed).getByRole('progressbar', {name: 'Uploading office.png'}).getAttribute(
          'aria-valuenow'
        )
      ).toBe('25')
    );
    expect(trayItems()).toBeNull();
    // The caret is on the line after the image, in the text.
    expect(document.activeElement).toBe(box);
    await user.keyboard('After');

    answerUploads([photo]);
    await waitFor(() =>
      expect(placed.querySelector('img')?.getAttribute('src')).toBe(
        `/api/v1/media/${idOf(photo)}/large`
      )
    );
    expect(within(placed).queryByRole('progressbar')).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Post'}));

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toEqual({
      body: `Before\n\n![](attachment:${idOf(photo)})\n\nAfter`,
      attachments: [{id: idOf(photo), altText: ''}]
    });
    expect(images()).toHaveLength(0);
  });

  it('posts once an image in the text has uploaded, with its place in the text', async () => {
    const photo = localFile('office.png', 'image/png');
    const {api, user} = await insertAfterText([photo]);

    await user.keyboard(sendShortcut);
    await announced('Your post will go once your files have uploaded.');
    expect(api.calls(CREATE)).toHaveLength(0);

    answerUploads([photo]);

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toMatchObject({
      body: `Before\n\n![](attachment:${idOf(photo)})`
    });
  });

  it('pastes an image into the text at the caret, and a file into the attachments', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();
    await user.click(box);
    await user.keyboard('Look:');
    const screenshot = localFile('Screenshot.png', 'image/png');
    const agenda = localFile('agenda.pdf', 'application/pdf');

    fireEvent.paste(box, {
      clipboardData: {types: ['Files'], files: [screenshot, agenda], getData: () => ''}
    });

    await waitFor(() => expect(images()).toHaveLength(1));
    expect(xhr.requests.map(request => request.file?.name)).toEqual([
      'Screenshot.png',
      'agenda.pdf'
    ]);
    const tray = trayItems()!;
    expect(within(tray).getAllByRole('listitem')).toHaveLength(1);
    expect(within(tray).getByText('agenda.pdf')).toBeDefined();

    answerUploads([screenshot, agenda]);
    await waitFor(() => expect(xhr.pending()).toHaveLength(0));
    await user.click(screen.getByRole('button', {name: 'Post'}));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toMatchObject({
      body: `Look:\n\n![](attachment:${idOf(screenshot)})`,
      attachments: [{id: idOf(screenshot), altText: ''}, {id: idOf(agenda, 2)}]
    });
  });

  it('drops an image into the text, and other files into the attachments, each once', async () => {
    const {user, editor} = renderComposer();
    const box = await editor();
    await user.click(box);
    const photo = localFile('dropped.png', 'image/png');
    const notes = localFile('notes.pdf', 'application/pdf');
    const dataTransfer = {types: ['Files'], files: [photo, notes], dropEffect: 'none'};

    fireEvent.dragEnter(box, {dataTransfer});
    fireEvent.dragOver(box, {dataTransfer});
    fireEvent.drop(box, {dataTransfer});

    await waitFor(() => expect(images()).toHaveLength(1));
    expect(xhr.requests.map(request => request.file?.name)).toEqual(['dropped.png', 'notes.pdf']);
    expect(within(trayItems()!).getAllByRole('listitem')).toHaveLength(1);

    // Dropped beside the text, on the composer's frame: attachments, as before.
    const frame = screen.getByRole('toolbar', {name: 'Formatting'}).parentElement!;
    const more = localFile('more.png', 'image/png');
    fireEvent.drop(frame, {dataTransfer: {types: ['Files'], files: [more]}});

    expect(xhr.latest().file?.name).toBe('more.png');
    expect(within(trayItems()!).getByText('more.png')).toBeDefined();
    expect(images()).toHaveLength(1);
  });

  it('selects an image with Backspace from the line after it, then removes it and its upload', async () => {
    const photo = localFile('office.png', 'image/png');
    const {api, user, box} = await insertAfterText([photo]);
    answerUploads([photo]);
    await waitFor(() => expect(xhr.pending()).toHaveLength(0));

    await user.keyboard('{Backspace}');

    await announced('Image selected, without alt text');
    expect(images()).toHaveLength(1);

    await user.keyboard('{Backspace}');

    await waitFor(() => expect(images()).toHaveLength(0));
    await announced('office.png removed.');
    expect(api.calls(DELETE).map(call => call.params.id)).toEqual([idOf(photo)]);
    // The caret is back in the text where the image was, at the end of the line before it.
    expect(document.activeElement).toBe(box);
    await user.keyboard('!');
    await user.click(screen.getByRole('button', {name: 'Post'}));
    await waitFor(() => expect(api.calls(CREATE)[0]?.body).toEqual({body: 'Before!'}));
  });

  it('selects an image with the arrow keys, and moves past it', async () => {
    const photo = localFile('office.png', 'image/png');
    const {api, user} = await insertAfterText([photo]);
    answerUploads([photo]);
    await waitFor(() => expect(xhr.pending()).toHaveLength(0));

    // Up from the (empty) line after it selects it; up again goes past it, to the line before.
    // (From a line with text, Lexical measures lines in the browser, which jsdom can't.)
    await user.keyboard('{ArrowUp}');
    await announced('Image selected, without alt text');
    await user.keyboard('{ArrowUp}!');
    // Delete at the end of the line before selects it too; down goes past it.
    await user.keyboard('{Delete}');
    await announced('Image selected, without alt text');
    await user.keyboard('{ArrowDown}After');

    await user.click(screen.getByRole('button', {name: 'Post'}));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toMatchObject({
      body: `Before!\n\n![](attachment:${idOf(photo)})\n\nAfter`
    });
  });

  it('removes an image with its Remove button, stopping its upload, and goes back to the text', async () => {
    const photo = localFile('office.png', 'image/png');
    const {user, box} = await insertAfterText([photo]);

    const placed = image('Image without alt text');
    await user.click(within(placed).getByRole('button', {name: 'Remove image'}));

    await waitFor(() => expect(images()).toHaveLength(0));
    expect(xhr.latest().aborted).toBe(true);
    await announced('Upload of office.png cancelled.');
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(trayItems()).toBeNull();
  });

  it('describes an image in its alt text, written in the text and kept as its description', async () => {
    const photo = localFile('office.png', 'image/png');
    const {api, user} = await insertAfterText([photo]);
    answerUploads([photo]);

    await user.click(screen.getByRole('button', {name: 'Add alt text'}));
    const dialog = await screen.findByRole('dialog', {name: 'Alt text'});
    const field = within(dialog).getByRole('textbox', {
      name: 'Describe the image for people who can’t see it'
    });
    expect(document.activeElement).toBe(field);
    // Up to 300 characters, as the server takes.
    await user.paste('x'.repeat(301));
    expect(within(dialog).getByText('Alt text can be up to 300 characters.')).toBeDefined();
    expect(within(dialog).getByRole('button', {name: 'Save'}).hasAttribute('disabled')).toBe(true);
    await user.clear(field);
    await user.type(field, 'The new office, [[level 3]');
    await user.click(within(dialog).getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const placed = image('Image: The new office, [level 3]');
    // Named by the alt text, as every image has them.
    expect(
      within(placed).getByRole('button', {name: 'Edit alt text: The new office, [level 3]'})
    ).toBeDefined();
    expect(
      within(placed).getByRole('button', {name: 'Remove image: The new office, [level 3]'})
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Post'}));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toEqual({
      // Every ASCII punctuation character escaped, so it reads back exactly.
      body: `Before\n\n![The new office\\, \\[level 3\\]](attachment:${idOf(photo)})`,
      attachments: [{id: idOf(photo), altText: 'The new office, [level 3]'}]
    });
  });

  it('shows a failed upload in the text, tries again, and won’t post until it’s settled', async () => {
    const photo = localFile('office.png', 'image/png');
    const {api, user} = await insertAfterText([photo]);

    xhr.latest().respond(503, {type: 'about:blank', title: 'x', status: 503});

    const placed = image('Image without alt text');
    expect(
      await within(placed).findByText('Beacon ran into a problem. Try again in a moment.')
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Post'}));
    expect(
      await screen.findByText('Some files weren’t uploaded. Try them again or remove them.')
    ).toBeDefined();
    expect(api.calls(CREATE)).toHaveLength(0);

    await user.click(within(placed).getByRole('button', {name: 'Try again to upload office.png'}));

    expect(xhr.requests).toHaveLength(2);
    expect(within(placed).getByRole('progressbar', {name: 'Uploading office.png'})).toBeDefined();
  });

  it('keeps an image taken out with the text around it, in the tray; once removed, undo can’t post it', async () => {
    const photo = localFile('office.png', 'image/png');
    const {api, user} = await insertAfterText([photo]);
    answerUploads([photo]);
    await waitFor(() => expect(xhr.pending()).toHaveLength(0));

    await user.keyboard('{Control>}a{/Control}{Backspace}');

    await waitFor(() => expect(images()).toHaveLength(0));
    const tray = trayItems()!;
    expect(within(tray).getByText('office.png')).toBeDefined();
    await user.click(within(tray).getByRole('button', {name: 'Remove office.png'}));
    await waitFor(() => expect(trayItems()).toBeNull());

    await user.keyboard('{Control>}z{/Control}');

    const gone = await screen.findByRole('group', {name: 'Image without alt text'});
    expect(
      within(gone).getByText('This image was removed from the post, so it won’t be posted here.')
    ).toBeDefined();
    expect(within(gone).queryByRole('button', {name: 'Add alt text'})).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Post'}));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toEqual({body: 'Before'});
  });

  it('shows an image copied from a composer on another page as removed, and doesn’t post it', async () => {
    const photo = localFile('office.png', 'image/png');
    const {api, user, box} = await insertAfterText([photo]);
    answerUploads([photo]);
    await waitFor(() => expect(xhr.pending()).toHaveLength(0));
    // What Lexical copies from a composer in another tab: its first image, by its draft key.
    vi.resetModules();
    const other = await import('../attachments/useDraftAttachments');
    const theirs = renderHook(() => other.useDraftAttachments({announce: vi.fn()}));
    act(() => void theirs.result.current.add([localFile('theirs.png', 'image/png')]));
    const copied = JSON.stringify({
      namespace: 'beacon-composer',
      nodes: [
        {
          type: 'beacon-image',
          version: 1,
          draftKey: theirs.result.current.items[0]!.key,
          attachmentId: '',
          alt: 'Theirs'
        }
      ]
    });

    fireEvent.paste(box, {
      clipboardData: {
        types: ['application/x-lexical-editor'],
        files: [],
        getData: (type: string) => (type === 'application/x-lexical-editor' ? copied : '')
      }
    });

    const pasted = await screen.findByRole('group', {name: 'Image: Theirs'});
    expect(
      within(pasted).getByText('This image was removed from the post, so it won’t be posted here.')
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Post'}));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toMatchObject({
      attachments: [{id: idOf(photo), altText: ''}]
    });
    expect((api.calls(CREATE)[0]?.body as {body: string}).body).not.toContain('Theirs');
  });

  it('moves an image the server finds isn’t one to the attachments, as a file', async () => {
    const photo = localFile('scan.png', 'image/png');
    await insertAfterText([photo]);

    xhr
      .latest()
      .respond(201, fileFixture(1, {name: 'scan.png', contentType: 'application/octet-stream'}));

    await waitFor(() => expect(images()).toHaveLength(0));
    expect(within(trayItems()!).getByText('scan.png')).toBeDefined();
    await announced('scan.png isn’t an image, so it’s attached below the text instead.');
  });

  it('keeps keys on an image’s buttons theirs, and Tab from a selected image reaches them', async () => {
    const photo = localFile('office.png', 'image/png');
    const {user, box} = await insertAfterText([photo]);
    answerUploads([photo]);
    const placed = image('Image without alt text');
    const buttons = within(placed).getAllByRole('button');
    // Out of the Tab order until the image is selected, so Tab doesn't stop twice at every image.
    expect(buttons.map(button => button.tabIndex)).toEqual([-1, -1]);
    await user.keyboard('{Backspace}');
    await announced('Image selected, without alt text');

    await user.tab();

    expect(document.activeElement).toBe(within(placed).getByRole('button', {name: 'Add alt text'}));
    await user.tab();
    expect(document.activeElement).toBe(within(placed).getByRole('button', {name: 'Remove image'}));
    const lines = box.querySelectorAll('p').length;
    await user.keyboard('{Enter}');

    await waitFor(() => expect(images()).toHaveLength(0));
    // Enter pressed the button; it didn't start a new line in the text.
    expect(box.querySelectorAll('p').length).toBe(lines);
  });

  it('places at most as many images as the post can still take', async () => {
    const photos = Array.from({length: 11}, (_, index) =>
      localFile(`photo-${index + 1}.jpg`, 'image/jpeg')
    );
    const {editor, user} = renderComposer();
    await user.click(await editor());

    await user.upload(imagePicker(), photos);

    await waitFor(() => expect(images()).toHaveLength(10));
    expect(
      screen.getByText('You can attach up to 10 files. 1 wasn’t added.')
    ).toBeDefined();
    const insert = screen.getByRole('button', {name: 'Insert image'});
    expect(insert.hasAttribute('disabled')).toBe(true);
  });

  it('offers Insert image only while the post can take attachments', async () => {
    const {user, editor} = renderComposer();
    await editor();
    const insert = screen.getByRole('button', {name: 'Insert image'});
    expect(insert.hasAttribute('disabled')).toBe(false);

    await user.click(screen.getByRole('button', {name: 'Add poll'}));

    expect(screen.getByRole('button', {name: 'Insert image'}).hasAttribute('disabled')).toBe(true);
  });
});

describe('images in a post being edited', () => {
  const placedImage = imageFixture(1, {altText: 'Grid description'});
  const gridImage = imageFixture(2);
  const body = `Intro\n\n![The office](attachment:${placedImage.id})\n\nOutro`;

  function renderEditor(fields: Partial<Post> = {}) {
    const post = postFixture(7, {
      body,
      attachments: [placedImage, gridImage],
      author: summaryOf(owner),
      viewer: {canEdit: true},
      ...fields
    });
    const onDone = vi.fn();
    const rendered = renderComponent(<PostEditor post={post} onDone={onDone} />, {
      routes: {
        [EDIT]: () => json({...post, editedAt: '2027-01-02T10:00:00Z'}),
        [DELETE]: () => noContent()
      }
    });
    return {...rendered, onDone, editor: () => screen.findByRole('textbox', {name: 'Edit post'})};
  }

  it('shows a placed image in its place and the others in the tray, and saves nothing untouched', async () => {
    const {api, user, onDone, editor} = renderEditor();
    await editor();

    const placed = image('Image: The office');
    expect(placed.querySelector('img')?.getAttribute('src')).toBe(
      `/api/v1/media/${placedImage.id}/large`
    );
    expect(within(trayItems()!).getAllByRole('listitem')).toHaveLength(1);
    expect(within(trayItems()!).getByText(gridImage.name)).toBeDefined();

    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(api.calls(EDIT)).toHaveLength(0);
  });

  it('saves the text and the attachments together when an image is described again', async () => {
    const {api, user, editor} = renderEditor();
    await editor();

    await user.click(screen.getByRole('button', {name: 'Edit alt text: The office'}));
    const field = await screen.findByRole('textbox', {
      name: 'Describe the image for people who can’t see it'
    });
    expect((field as HTMLInputElement).value).toBe('The office');
    await user.clear(field);
    await user.type(field, 'The new office{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(api.calls(EDIT)).toHaveLength(1));
    expect(api.calls(EDIT)[0]?.body).toEqual({
      body: `Intro\n\n![The new office](attachment:${placedImage.id})\n\nOutro`,
      attachments: [
        {id: placedImage.id, altText: 'The new office'},
        {id: gridImage.id, altText: ''}
      ]
    });
  });

  it('takes a removed image out of the text and the attachments in one save', async () => {
    const {api, user, editor} = renderEditor();
    await editor();

    const placed = image('Image: The office');
    await user.click(within(placed).getByRole('button', {name: 'Remove image: The office'}));
    await waitFor(() => expect(images()).toHaveLength(0));
    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(api.calls(EDIT)).toHaveLength(1));
    expect(api.calls(EDIT)[0]?.body).toEqual({
      body: 'Intro\n\nOutro',
      attachments: [{id: gridImage.id, altText: ''}]
    });
    // The post's own attachment is deleted by saving, not before.
    expect(api.calls(DELETE)).toHaveLength(0);
  });

  it('shows an image that isn’t one of the post’s as its alt text, as readers see it', async () => {
    const stranger = imageFixture(9);
    renderEditor({body: `Intro\n\n![Someone else’s](attachment:${stranger.id})`});
    const box = await screen.findByRole('textbox', {name: 'Edit post'});

    expect(images()).toHaveLength(0);
    expect(box.textContent).toContain('Someone else’s');
  });
});

describe('images in an unsent post’s text', () => {
  it('keeps the images it places, shown from its attachments, without offering more', async () => {
    const photo = imageFixture(1);
    const onSubmit = vi.fn();
    const {user} = renderComponent(
      <DraftEditor
        body={`Look\n\n![Our office](attachment:${photo.id})`}
        allowsEmpty
        attachments={[photo]}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />
    );
    await screen.findByRole('textbox', {name: 'Edit post'});

    expect(image('Image: Our office').querySelector('img')?.getAttribute('src')).toBe(
      `/api/v1/media/${photo.id}/large`
    );
    expect(screen.queryByRole('button', {name: 'Insert image'})).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Post'}));

    expect(onSubmit).toHaveBeenCalledWith(`Look\n\n![Our office](attachment:${photo.id})`, null);
  });

  it('sends each of its images once, and no image it doesn’t have, pasted or not', async () => {
    const photo = imageFixture(1);
    const stranger = imageFixture(2);
    const onSubmit = vi.fn();
    const {user} = renderComponent(
      <DraftEditor
        body={`Look\n\n![Our office](attachment:${photo.id})`}
        allowsEmpty
        attachments={[photo]}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />
    );
    const box = await screen.findByRole('textbox', {name: 'Edit post'});
    await user.click(box);
    const copied = JSON.stringify({
      namespace: 'beacon-composer',
      nodes: [photo.id, stranger.id].map((attachmentId, index) => ({
        type: 'beacon-image',
        version: 1,
        draftKey: '',
        attachmentId,
        alt: `Pasted ${index + 1}`
      }))
    });

    fireEvent.paste(box, {
      clipboardData: {
        types: ['application/x-lexical-editor'],
        files: [],
        getData: (type: string) => (type === 'application/x-lexical-editor' ? copied : '')
      }
    });
    await waitFor(() => expect(images()).toHaveLength(3));
    await user.click(screen.getByRole('button', {name: 'Post'}));

    // A second copy would have the server refuse the post, and so would another post's image.
    const [body] = onSubmit.mock.lastCall as [string];
    expect(body.split(photo.id)).toHaveLength(2);
    expect(body).toContain(`![Our office](attachment:${photo.id})`);
    expect(body).not.toContain(stranger.id);
  });

  it('shows image blocks as their alt text when it has no attachments', async () => {
    const onSubmit = vi.fn();
    const {user} = renderComponent(
      <DraftEditor
        body={`Look\n\n![Our office](attachment:${imageFixture(1).id})`}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />
    );
    const box = await screen.findByRole('textbox', {name: 'Edit post'});

    expect(images()).toHaveLength(0);
    expect(box.textContent).toContain('Our office');
    await user.click(screen.getByRole('button', {name: 'Post'}));
    expect(onSubmit).toHaveBeenCalledWith('Look\n\nOur office', null);
  });
});
