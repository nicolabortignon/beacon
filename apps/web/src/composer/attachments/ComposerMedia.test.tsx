import {IDEMPOTENCY_KEY_HEADER, type LinkPreview, type Poll, type Post} from '@beacon/core';
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {lastAnnouncement} from '../../test/announcements';
import {
  design,
  groupRefOf,
  groupSummaryOf,
  owner,
  postFixture,
  summaryOf
} from '../../test/fixtures';
import {
  fileFixture,
  imageFixture,
  linkPreviewFixture,
  localFile,
  stubObjectUrls,
  uploadOf
} from '../../test/mediaFixtures';
import {sessionQueryKey} from '../../lib/session';
import {json, type MockRequest, noContent, problem} from '../../test/mockApi';
import {type MockXhr, mockXhr} from '../../test/mockXhr';
import {renderApp} from '../../test/renderApp';
import {renderComponent} from '../../test/renderComponent';
import {PostEditor} from '../Composer';
import {PostComposer, preloadComposer} from '../index';

// The new post's editor shows at once, as it does once its chunk has loaded.
await preloadComposer();

const CREATE = 'POST /api/v1/groups/:id/posts';
const EDIT = 'PATCH /api/v1/posts/:id';
const DELETE = 'DELETE /api/v1/uploads/:id';
const LOGOUT = 'POST /api/v1/auth/logout';
/** The question before leaving or signing out, if it's open (toasts are alert dialogs too). */
const openQuestion = () =>
  screen.queryByRole('alertdialog', {name: /^(Leave|Sign out) without (posting|saving)\?$/});
const PREVIEW = 'POST /api/v1/link-previews';
const sendShortcut = '{Control>}{Enter}{/Control}';

/** How long a test waits for the link preview: the debounce, then the request. */
const PREVIEW_ARRIVES = {timeout: 3000};

/** The server's answer to a new post: what was sent, with the attachments' records. */
function created({body}: MockRequest): Response {
  const request = body as {body: string};
  return json(
    postFixture(50, {
      body: request.body,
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

/** The composer's file picker, behind the attach button (the toolbar's takes images only). */
function filePicker(root: ParentNode = document): HTMLInputElement {
  const input = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="file"]')).find(
    candidate => candidate.accept === ''
  );
  if (!input) throw new Error('No file picker');
  return input;
}

/** Waits for the announcer to say `message`: a new region stays quiet for its first moment. */
const announced = (message: string) => waitFor(() => expect(lastAnnouncement()).toBe(message));
const tray = () => screen.getByRole('list', {name: 'Attachments'});
const postButton = () => screen.getByRole('button', {name: 'Post'});

/** Answers the upload of each file, in order, as the server would. */
function answerUploads(files: File[], from = 1) {
  files.forEach((file, index) => {
    // The body holds a copy of the file, under its name.
    const request = xhr.pending().find(candidate => candidate.file?.name === file.name);
    if (!request) throw new Error(`${file.name} isn't being uploaded`);
    request.respond(201, uploadOf(file, from + index));
  });
}

describe('attaching files to a new post', () => {
  it('uploads picked files at once, with their progress, and posts them', async () => {
    const {api, user, editor} = renderComposer();
    await editor();
    const photo = localFile('beach.jpg', 'image/jpeg', 4000);
    const agenda = localFile('agenda.pdf', 'application/pdf', 2000);

    // The attach button opens the file picker, for several files of any kind.
    const opened = vi.spyOn(filePicker(), 'click').mockImplementation(() => {});
    await user.click(screen.getByRole('button', {name: 'Attach images or files'}));
    expect(opened).toHaveBeenCalledOnce();
    expect(filePicker().multiple).toBe(true);
    expect(filePicker().accept).toBe('');
    opened.mockRestore();
    await user.upload(filePicker(), [photo, agenda]);

    expect(xhr.requests.map(request => request.file?.name)).toEqual(['beach.jpg', 'agenda.pdf']);
    expect(within(tray()).getAllByRole('listitem')).toHaveLength(2);
    await announced('Uploading 2 files.');
    xhr.requests[0]!.progress(2000, 4000);
    await waitFor(() =>
      expect(
        screen
          .getByRole('progressbar', {name: 'Uploading beach.jpg, 1 of 2'})
          .getAttribute('aria-valuenow')
      ).toBe('50')
    );
    // Several files are announced as one: a third of their bytes has gone.
    await announced('Uploading 2 files: 25%.');

    // The image shows straight away, from the reader's own copy.
    expect(within(tray()).getAllByRole('presentation')[0]!.getAttribute('src')).toMatch(/^blob:/);

    answerUploads([photo, agenda]);
    await waitFor(() =>
      expect(
        screen.getByRole('button', {name: 'Add description to beach.jpg, 1 of 2'})
      ).toBeDefined()
    );
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('button', {name: 'Remove agenda.pdf, 2 of 2'})).toBeDefined();
    await announced('2 files uploaded.');

    await user.click(await editor());
    await user.keyboard(`Offsite plans${sendShortcut}`);

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toEqual({
      body: 'Offsite plans',
      attachments: [{id: uploadOf(photo, 1).id, altText: ''}, {id: uploadOf(agenda, 2).id}]
    });
    // The composer is free for the next post.
    expect(screen.queryByRole('list', {name: 'Attachments'})).toBeNull();
  });

  it('cancels an upload, or removes an uploaded file, and focus stays in the composer', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();
    const first = localFile('first.jpg', 'image/jpeg');
    const second = localFile('second.jpg', 'image/jpeg');
    await user.upload(filePicker(), [first, second]);
    answerUploads([second], 2);
    await waitFor(() =>
      expect(screen.getByRole('button', {name: 'Remove second.jpg, 2 of 2'})).toBeDefined()
    );

    await user.click(screen.getByRole('button', {name: 'Cancel upload of first.jpg, 1 of 2'}));

    expect(xhr.requests[0]!.aborted).toBe(true);
    // The last of the batch: how it went, too.
    await announced('Upload of first.jpg cancelled. 1 file uploaded.');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Remove second.jpg'}))
    );

    await user.keyboard('{Enter}');

    await waitFor(() => expect(screen.queryByRole('list', {name: 'Attachments'})).toBeNull());
    expect(api.calls(DELETE).map(call => call.params.id)).toEqual([uploadOf(second, 2).id]);
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it('says why an upload failed, tries again on request, and won’t post until it’s settled', async () => {
    const {api, user, editor} = renderComposer();
    const photo = localFile('beach.jpg', 'image/jpeg');
    await user.upload(filePicker(), [photo]);

    xhr.latest().respond(503, {type: 'about:blank', title: 'x', status: 503});

    expect(
      await screen.findByText('Beacon ran into a problem. Try again in a moment.')
    ).toBeDefined();
    await announced(
      'beach.jpg wasn’t uploaded. Beacon ran into a problem. Try again in a moment.'
    );
    await user.click(await editor());
    await user.keyboard(`Beach day${sendShortcut}`);
    expect(
      await screen.findByText('Some files weren’t uploaded. Try them again or remove them.')
    ).toBeDefined();
    expect(api.calls(CREATE)).toHaveLength(0);

    await user.click(screen.getByRole('button', {name: 'Try again to upload beach.jpg'}));
    expect(xhr.requests).toHaveLength(2);
    // The button went with the failure: focus moves to the item's own button.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', {name: 'Cancel upload of beach.jpg'})
      )
    );
    answerUploads([photo]);
    await waitFor(() =>
      expect(screen.getByRole('button', {name: 'Add description to beach.jpg'})).toBeDefined()
    );
  });

  it('doesn’t offer to try again when the server would refuse the file again', async () => {
    const {user, editor} = renderComposer();
    await editor();
    await user.upload(filePicker(), [localFile('huge.zip', 'application/zip')]);

    xhr
      .latest()
      .respond(413, {type: 'about:blank', title: 'x', status: 413, code: 'upload_too_large'});

    expect(await screen.findByText('This file is too large to upload.')).toBeDefined();
    expect(screen.queryByRole('button', {name: /Try again/})).toBeNull();
    expect(screen.getByRole('button', {name: 'Remove huge.zip'})).toBeDefined();
  });

  it('posts once the files have uploaded, when Post comes first', async () => {
    const {api, user, editor} = renderComposer();
    const photo = localFile('beach.jpg', 'image/jpeg');
    await user.upload(filePicker(), [photo]);
    await user.click(await editor());
    await user.keyboard('Beach day');

    await user.click(postButton());

    await announced('Your post will go once your files have uploaded.');
    expect(api.calls(CREATE)).toHaveLength(0);

    answerUploads([photo]);

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toEqual({
      body: 'Beach day',
      attachments: [{id: uploadOf(photo, 1).id, altText: ''}]
    });
  });

  it('posts attachments without any text', async () => {
    const {api, user, editor} = renderComposer();
    await editor();
    const photo = localFile('beach.jpg', 'image/jpeg');
    expect(postButton().hasAttribute('disabled')).toBe(true);

    await user.upload(filePicker(), [photo]);
    answerUploads([photo]);
    await waitFor(() => expect(postButton().hasAttribute('disabled')).toBe(false));
    await user.click(postButton());

    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({
        body: '',
        attachments: [{id: uploadOf(photo, 1).id, altText: ''}]
      })
    );
  });

  it('describes an image, on one line and up to 1,000 characters', async () => {
    const {api, user, editor} = renderComposer();
    await editor();
    const photo = localFile('beach.jpg', 'image/jpeg');
    await user.upload(filePicker(), [photo]);
    answerUploads([photo]);
    const describe = await screen.findByRole('button', {name: 'Add description to beach.jpg'});

    await user.click(describe);
    const dialog = await screen.findByRole('dialog', {name: 'Describe this image'});
    const field = within(dialog).getByRole('textbox', {name: 'Description'});
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.change(field, {target: {value: 'x'.repeat(1001)}});
    expect(
      await within(dialog).findByText('Descriptions can be up to 1,000 characters.')
    ).toBeDefined();
    expect(within(dialog).getByRole('button', {name: 'Save'}).hasAttribute('disabled')).toBe(true);

    await user.clear(field);
    await user.type(field, 'Waves on the beach at sunset');
    await user.click(within(dialog).getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const edit = screen.getByRole('button', {name: 'Edit description of beach.jpg'});
    await waitFor(() => expect(document.activeElement).toBe(edit));
    await user.click(await editor());
    await user.keyboard(sendShortcut);
    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({
        body: '',
        attachments: [{id: uploadOf(photo, 1).id, altText: 'Waves on the beach at sunset'}]
      })
    );
  });

  it('takes 10 files at most, and says how many were left out', async () => {
    const {user, editor} = renderComposer();
    await editor();
    const files = Array.from({length: 12}, (_, index) => localFile(`p${index}.jpg`, 'image/jpeg'));

    await user.upload(filePicker(), files);

    expect(within(tray()).getAllByRole('listitem')).toHaveLength(10);
    expect(xhr.requests).toHaveLength(10);
    expect(screen.getByText('You can attach up to 10 files. 2 weren’t added.')).toBeDefined();
  });

  it('tells files with the same name apart by their place', async () => {
    const {user, editor} = renderComposer();
    await editor();
    const pasted = [1, 2, 3].map(() => localFile('image.png', 'image/png'));

    await user.upload(filePicker(), pasted);

    expect(
      within(tray())
        .getAllByRole('button')
        .map(button => button.getAttribute('aria-label'))
    ).toEqual([
      'Cancel upload of image.png, 1 of 3',
      'Add description to image.png, 1 of 3',
      'Cancel upload of image.png, 2 of 3',
      'Add description to image.png, 2 of 3',
      'Cancel upload of image.png, 3 of 3',
      'Add description to image.png, 3 of 3'
    ]);
    expect(screen.getByRole('progressbar', {name: 'Uploading image.png, 2 of 3'})).toBeDefined();
  });

  it('turns the attach button off at 10 files, and says why', async () => {
    const {user, editor} = renderComposer();
    await editor();
    const attach = () => screen.getByRole('button', {name: 'Attach images or files'});
    const files = Array.from({length: 10}, (_, index) => localFile(`p${index}.jpg`, 'image/jpeg'));

    await user.upload(filePicker(), files);

    expect(attach().hasAttribute('disabled')).toBe(true);
    const reason = document.getElementById(attach().getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toBe('You’ve attached 10 files, the most a post can have.');

    await user.click(screen.getByRole('button', {name: 'Cancel upload of p0.jpg, 1 of 10'}));

    expect(attach().hasAttribute('disabled')).toBe(false);
    expect(attach().hasAttribute('aria-describedby')).toBe(false);
  });

  it('takes files dropped anywhere on the composer', async () => {
    const {editor} = renderComposer();
    await editor();
    const frame = screen.getByRole('toolbar', {name: 'Formatting'}).parentElement!;
    const photo = localFile('dropped.png', 'image/png');
    const dataTransfer = {types: ['Files'], files: [photo], dropEffect: 'none'};

    fireEvent.dragEnter(frame, {dataTransfer});
    fireEvent.dragOver(frame, {dataTransfer});
    expect(dataTransfer.dropEffect).toBe('copy');
    fireEvent.drop(frame, {dataTransfer});

    expect(xhr.latest().file?.name).toBe('dropped.png');
    expect(within(tray()).getByText('dropped.png')).toBeDefined();
  });

  it('takes files pasted into the text, but not text that comes with a picture of itself', async () => {
    // Lexical tells pastes apart by their classes, which jsdom lacks.
    vi.stubGlobal('ClipboardEvent', class ClipboardEvent extends Event {});
    vi.stubGlobal('DragEvent', class DragEvent extends Event {});
    const {user, editor} = renderComposer();
    const box = await editor();
    await user.click(box);
    // (Pasted images go in the text: see images/ComposerImages.test.tsx.)
    const minutes = localFile('minutes.pdf', 'application/pdf');

    fireEvent.paste(box, {
      clipboardData: {types: ['Files'], files: [minutes], getData: () => ''}
    });

    expect(xhr.latest().file?.name).toBe('minutes.pdf');
    expect(within(tray()).getByText('minutes.pdf')).toBeDefined();

    fireEvent.paste(box, {
      clipboardData: {
        types: ['text/plain', 'Files'],
        files: [localFile('cells.png', 'image/png')],
        getData: (type: string) => (type === 'text/plain' ? 'Quarterly numbers' : '')
      }
    });

    await waitFor(() => expect(box.textContent).toContain('Quarterly numbers'));
    expect(xhr.requests).toHaveLength(1);
  });
});

describe('link previews in the composer', () => {
  it('fetches the first link’s preview once typing stops, and leaves it off when removed', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();

    await user.click(box);
    await user.keyboard('See https://news.example/a and https://news.example/b');

    // Not while typing.
    expect(api.calls(PREVIEW)).toHaveLength(0);
    // A skeleton holds its place meanwhile.
    await waitFor(
      () => expect(document.querySelector('[data-link-preview="loading"]')).not.toBeNull(),
      PREVIEW_ARRIVES
    );
    const card = await screen.findByRole('group', {name: 'Link preview'}, PREVIEW_ARRIVES);
    expect(api.calls(PREVIEW).map(call => call.body)).toEqual([{url: 'https://news.example/a'}]);
    expect(within(card).getByText('Northwind moves to Leeds')).toBeDefined();
    expect(within(card).getByText('Example News')).toBeDefined();

    await user.click(within(card).getByRole('button', {name: 'Remove link preview'}));

    expect(screen.queryByRole('group', {name: 'Link preview'})).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard(sendShortcut);
    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({
        body: 'See https://news.example/a and https://news.example/b',
        linkPreview: false
      })
    );
  });

  it('asks once per pause in typing, and a different first link brings the preview back', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();
    await user.click(box);
    await user.keyboard('Read https://news.example/a');
    const card = await screen.findByRole('group', {name: 'Link preview'}, PREVIEW_ARRIVES);
    expect(api.calls(PREVIEW)).toHaveLength(1);
    await user.click(within(card).getByRole('button', {name: 'Remove link preview'}));

    await user.keyboard('{Control>}a{/Control}Read https://other.example/b instead');

    expect(await screen.findByRole('group', {name: 'Link preview'}, PREVIEW_ARRIVES)).toBeDefined();
    expect(api.calls(PREVIEW).map(call => call.body)).toEqual([
      {url: 'https://news.example/a'},
      {url: 'https://other.example/b'}
    ]);
    await user.keyboard(sendShortcut);
    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({body: 'Read https://other.example/b instead'})
    );
  });

  it('shows no preview while the post has attachments', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();
    await user.upload(filePicker(), [localFile('beach.jpg', 'image/jpeg')]);

    await user.click(box);
    await user.keyboard('See https://news.example/a');
    await new Promise(resolve => setTimeout(resolve, 1000));

    expect(api.calls(PREVIEW)).toHaveLength(0);
    expect(screen.queryByRole('group', {name: 'Link preview'})).toBeNull();
  });
});

describe('editing a post’s attachments', () => {
  const photo = imageFixture(1, {altText: 'The canal'});
  const agenda = fileFixture(2, {name: 'agenda.pdf'});

  function renderEditor(
    fields: Parameters<typeof postFixture>[1] = {},
    preview: LinkPreview | null = null
  ) {
    const post = postFixture(1, {
      body: 'Offsite',
      attachments: [photo, agenda],
      viewer: {canEdit: true},
      ...fields
    });
    const onDone = vi.fn();
    const rendered = renderComponent(<PostEditor post={post} onDone={onDone} />, {
      routes: {
        [EDIT]: () => json({...post, editedAt: '2026-12-31T10:00:00Z'}),
        [DELETE]: () => noContent(),
        [PREVIEW]: () => json({preview})
      }
    });
    return {...rendered, onDone, editor: () => screen.findByRole('textbox', {name: 'Edit post'})};
  }

  it('shows the post’s attachments, and saves the list as changed', async () => {
    const {api, user, onDone, editor} = renderEditor();
    await editor();
    expect(within(tray()).getAllByRole('listitem')).toHaveLength(2);
    expect(
      screen.getByRole('button', {name: 'Edit description of photo-1.jpg, 1 of 2'})
    ).toBeDefined();

    await user.click(screen.getByRole('button', {name: 'Remove agenda.pdf, 2 of 2'}));
    const added = localFile('terrace.jpg', 'image/jpeg');
    await user.upload(filePicker(), [added]);
    answerUploads([added], 7);
    await waitFor(() =>
      expect(
        screen.getByRole('button', {name: 'Add description to terrace.jpg, 2 of 2'})
      ).toBeDefined()
    );
    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    // The text is as it was, so only the list goes; the removed file stays until the server
    // detaches it.
    expect(api.calls(EDIT)[0]?.body).toEqual({
      attachments: [
        {id: photo.id, altText: 'The canal'},
        {id: uploadOf(added, 7).id, altText: ''}
      ]
    });
    expect(api.calls(DELETE)).toHaveLength(0);
  });

  it('changes nothing when nothing was changed', async () => {
    const {api, user, onDone, editor} = renderEditor();
    await editor();

    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(api.calls(EDIT)).toHaveLength(0);
  });

  it('deletes the files it uploaded when the edit is cancelled, and stops the others', async () => {
    const {api, user, onDone, editor} = renderEditor();
    await editor();
    const added = localFile('terrace.jpg', 'image/jpeg');
    const slow = localFile('plan.pdf', 'application/pdf');
    await user.upload(filePicker(), [added, slow]);
    answerUploads([added], 7);
    await waitFor(() =>
      expect(
        screen.getByRole('button', {name: 'Add description to terrace.jpg, 3 of 4'})
      ).toBeDefined()
    );

    await user.click(screen.getByRole('button', {name: 'Cancel'}));

    expect(onDone).toHaveBeenCalledOnce();
    expect(xhr.requests.find(request => request.file?.name === 'plan.pdf')?.aborted).toBe(true);
    // Only the new upload: the post's own files are the post's.
    await waitFor(() =>
      expect(api.calls(DELETE).map(call => call.params.id)).toEqual([uploadOf(added, 7).id])
    );
    expect(api.calls(EDIT)).toHaveLength(0);
  });

  it('turns a preview the author turned off back on when an edit changes the first link', async () => {
    const {api, user, onDone, editor} = renderEditor({
      body: 'See https://news.example/articles/office-move',
      attachments: [],
      linkPreview: null,
      linkPreviewOff: true
    });
    const box = await editor();

    await user.click(box);
    await user.keyboard('{Control>}a{/Control}See https://other.example/b');
    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(api.calls(EDIT)[0]?.body).toEqual({
      body: 'See https://other.example/b',
      linkPreview: true
    });
  });

  it('leaves a preview the author turned off alone while the first link stays', async () => {
    const {api, user, onDone, editor} = renderEditor({
      body: 'See https://news.example/articles/office-move',
      attachments: [],
      linkPreview: null,
      linkPreviewOff: true
    });
    const box = await editor();

    await user.click(box);
    await user.keyboard('{Control>}a{/Control}Read https://news.example/articles/office-move');
    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(api.calls(EDIT)[0]?.body).toEqual({
      body: 'Read https://news.example/articles/office-move'
    });
    expect(screen.queryByRole('group', {name: 'Link preview'})).toBeNull();
    expect(api.calls(PREVIEW)).toHaveLength(0);
  });

  it('asks for the preview of a post whose preview is on but not there yet', async () => {
    const {api, user, onDone, editor} = renderEditor(
      {body: 'See https://news.example/articles/office-move', attachments: [], linkPreview: null},
      linkPreviewFixture()
    );
    const box = await editor();

    expect(
      await screen.findByRole('group', {name: 'Link preview'}, PREVIEW_ARRIVES)
    ).toBeDefined();
    expect(api.calls(PREVIEW)[0]?.body).toEqual({
      url: 'https://news.example/articles/office-move'
    });

    // It's on already, so a new first link needs no `linkPreview`.
    await user.click(box);
    await user.keyboard('{Control>}a{/Control}See https://other.example/b');
    await user.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(api.calls(EDIT)[0]?.body).toEqual({body: 'See https://other.example/b'});
  });

  it('shows the post’s link preview, and turns it off when it’s removed', async () => {
    const {api, user, onDone, editor} = renderEditor({
      body: 'See https://news.example/articles/office-move',
      attachments: [],
      linkPreview: linkPreviewFixture()
    });
    await editor();
    const card = screen.getByRole('group', {name: 'Link preview'});

    await user.click(within(card).getByRole('button', {name: 'Remove link preview'}));
    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(api.calls(EDIT)[0]?.body).toEqual({linkPreview: false});
    // The post's own preview needed no fetching.
    expect(api.calls(PREVIEW)).toHaveLength(0);
  });

  it('takes no attachments on a post with a poll', async () => {
    const poll: Poll = {
      options: [
        {id: 'a', text: 'Tuesday', voteCount: 0},
        {id: 'b', text: 'Thursday', voteCount: 0}
      ],
      multipleChoice: false,
      closesAt: null,
      closedAt: null,
      voterCount: 0,
      viewerVotes: [],
      viewer: {canVote: true, canClose: true}
    };
    const {editor} = renderEditor({body: 'Which day?', attachments: [], poll});
    await editor();

    expect(
      screen.getByRole('button', {name: 'Attach images or files'}).hasAttribute('disabled')
    ).toBe(true);
  });
});

describe('leaving while files are on their way', () => {
  function renderHome(feed: Post[] = []) {
    return renderApp('/', {
      routes: {
        'GET /api/v1/groups': () => json({items: [groupSummaryOf(design)], nextCursor: null}),
        'GET /api/v1/groups/:id': () => json(design),
        'GET /api/v1/feed': () => json({items: feed, nextCursor: null, seenPostId: null}),
        'POST /api/v1/feed/seen': () => noContent(),
        [CREATE]: created,
        [EDIT]: () => json({...feed[0], editedAt: '2026-12-31T10:00:00Z'}),
        [DELETE]: () => noContent()
      }
    });
  }

  type User = ReturnType<typeof renderHome>['user'];

  const goToGroups = (user: User) =>
    user.click(
      within(screen.getByRole('navigation', {name: 'Main'})).getByRole('link', {name: 'Groups'})
    );

  /** Writes "Beach day" and posts it, with `files` attached: it waits for them. */
  async function postWaitingFor(user: User, files: File[]) {
    const box = await screen.findByRole('textbox', {name: 'Write a post'});
    await user.upload(filePicker(), files);
    await user.click(box);
    await user.keyboard(`Beach day${sendShortcut}`);
    return box;
  }

  async function signOut(user: User) {
    await user.click(screen.getByRole('button', {name: 'Account'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Sign out'}));
  }

  /** A post of the reader's, in the feed. */
  const ownPost = () =>
    postFixture(1, {
      body: 'Offsite',
      author: summaryOf(owner),
      group: groupRefOf(design),
      attachments: [],
      viewer: {canEdit: true}
    });

  /** Edits the feed's first post, attaches `file` and saves: the changes wait for it. */
  async function editWaitingFor(user: User, file: File) {
    const [article] = within(await screen.findByRole('feed', {name: 'Home feed'})).getAllByRole(
      'article'
    );
    await user.click(within(article!).getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Edit'}));
    await within(article!).findByRole('textbox', {name: 'Edit post'});
    await user.upload(filePicker(article), [file]);
    await user.click(within(article!).getByRole('button', {name: 'Save'}));
    return article!;
  }

  it('goes on to the page asked for once the waiting post has gone, and stays if a file fails', async () => {
    const {api, user, router} = renderHome();
    const photo = localFile('beach.jpg', 'image/jpeg');
    await postWaitingFor(user, [photo]);
    await goToGroups(user);
    await screen.findByRole('alertdialog', {name: 'Leave without posting?'});

    xhr.latest().respond(503, {type: 'about:blank', title: 'x', status: 503});

    await waitFor(() => expect(openQuestion()).toBeNull());
    expect(router.state.location.pathname).toBe('/');
    expect(
      await screen.findByText('Some files weren’t uploaded. Try them again or remove them.')
    ).toBeDefined();

    await user.click(screen.getByRole('button', {name: 'Try again to upload beach.jpg'}));
    await user.click(postButton());
    await goToGroups(user);
    await screen.findByRole('alertdialog', {name: 'Leave without posting?'});
    answerUploads([photo]);

    expect(await screen.findByRole('heading', {level: 1, name: 'Groups'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/groups');
    expect(openQuestion()).toBeNull();
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
  });

  it('asks before signing out while a post waits: cancel, or sign out without it', async () => {
    const {api, user, router} = renderHome();
    let deleted = () => {};
    api.on(DELETE, () => new Promise<Response>(resolve => (deleted = () => resolve(noContent()))));
    const photo = localFile('beach.jpg', 'image/jpeg');
    const film = localFile('film.mov', 'video/quicktime');
    await postWaitingFor(user, [photo, film]);
    answerUploads([photo]);
    await screen.findByRole('button', {name: 'Add description to beach.jpg, 1 of 2'});

    await signOut(user);
    const question = await screen.findByRole('alertdialog', {name: 'Sign out without posting?'});
    await user.click(within(question).getByRole('button', {name: 'Cancel'}));

    await waitFor(() => expect(openQuestion()).toBeNull());
    expect(api.calls(LOGOUT)).toHaveLength(0);
    expect(postButton().getAttribute('aria-disabled')).toBe('true');

    await signOut(user);
    await user.click(
      within(
        await screen.findByRole('alertdialog', {name: 'Sign out without posting?'})
      ).getByRole('button', {name: 'Sign out'})
    );

    // The finished upload is deleted first, while the session can still do it.
    await waitFor(() =>
      expect(api.calls(DELETE).map(call => call.params.id)).toEqual([uploadOf(photo, 1).id])
    );
    expect(xhr.requests.find(request => request.file?.name === 'film.mov')?.aborted).toBe(true);
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));
    expect(api.calls(LOGOUT)).toHaveLength(0);

    deleted();

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(api.calls(LOGOUT)).toHaveLength(1);
    expect(api.calls(CREATE)).toHaveLength(0);
  });

  it('asks about each thing waiting before signing out, and gives each up', async () => {
    const {api, user} = renderHome([ownPost()]);
    await editWaitingFor(user, localFile('reel.mov', 'video/quicktime'));
    const photo = localFile('beach.jpg', 'image/jpeg');
    await postWaitingFor(user, [photo, localFile('film.mov', 'video/quicktime')]);
    answerUploads([photo], 2);
    await screen.findByRole('button', {name: 'Add description to beach.jpg, 1 of 2'});
    const answer = async (title: string) =>
      user.click(
        within(await screen.findByRole('alertdialog', {name: title})).getByRole('button', {
          name: 'Sign out'
        })
      );

    await signOut(user);
    await answer('Sign out without saving?');
    expect(api.calls(LOGOUT)).toHaveLength(0);
    await answer('Sign out without posting?');

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(api.calls(LOGOUT)).toHaveLength(1);
    const stopped = xhr.requests.filter(request => request.aborted);
    expect(stopped.map(request => request.file?.name).sort()).toEqual(['film.mov', 'reel.mov']);
    expect(api.calls(DELETE).map(call => call.params.id)).toEqual([uploadOf(photo, 2).id]);
  });

  it('signs out only when told to: the question closes if the post goes meanwhile', async () => {
    const {api, user, router} = renderHome();
    const photo = localFile('beach.jpg', 'image/jpeg');
    await postWaitingFor(user, [photo]);
    await signOut(user);
    await screen.findByRole('alertdialog', {name: 'Sign out without posting?'});

    answerUploads([photo]);

    // The new post still needs the session to arrive.
    await waitFor(() => expect(openQuestion()).toBeNull());
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(LOGOUT)).toHaveLength(0);
    expect(router.state.location.pathname).toBe('/');
  });

  it('goes to sign in, without asking, when the session ends while a post waits', async () => {
    const {api, user, router, queryClient} = renderHome();
    await postWaitingFor(user, [localFile('film.mov', 'video/quicktime')]);

    // Revoked from another device: the next look at the session is refused.
    api.setUser(null);
    await act(() => queryClient.refetchQueries({queryKey: sessionQueryKey}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(openQuestion()).toBeNull();
    expect(xhr.latest().aborted).toBe(true);
  });

  it('stays at sign in when the session ends while it asks, the old request dropped', async () => {
    const {api, user, router, queryClient} = renderHome();
    await postWaitingFor(user, [localFile('film.mov', 'video/quicktime')]);
    await goToGroups(user);
    await screen.findByRole('alertdialog', {name: 'Leave without posting?'});

    api.setUser(null);
    await act(() => queryClient.refetchQueries({queryKey: sessionQueryKey}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    // Time enough for the page asked for before to follow, if it were going to.
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));
    expect(router.state.location.search).toEqual({redirect: '/'});
    expect(router.history.length).toBe(1);
  });

  it('asks before leaving a post that’s waiting for its files: stay, or leave without it', async () => {
    const {api, user, router} = renderHome();
    const box = await screen.findByRole('textbox', {name: 'Write a post'});
    const photo = localFile('beach.jpg', 'image/jpeg');
    const film = localFile('film.mov', 'video/quicktime');
    await user.upload(filePicker(), [photo, film]);
    answerUploads([photo]);
    await screen.findByRole('button', {name: 'Add description to beach.jpg, 1 of 2'});
    await user.click(box);
    await user.keyboard(`Beach day${sendShortcut}`);

    await goToGroups(user);
    const question = await screen.findByRole('alertdialog', {name: 'Leave without posting?'});
    await user.click(within(question).getByRole('button', {name: 'Stay'}));

    await waitFor(() => expect(openQuestion()).toBeNull());
    expect(router.state.location.pathname).toBe('/');
    expect(box.textContent).toBe('Beach day');

    await goToGroups(user);
    await user.click(
      within(
        await screen.findByRole('alertdialog', {name: 'Leave without posting?'})
      ).getByRole('button', {name: 'Leave'})
    );

    await waitFor(() => expect(router.state.location.pathname).toBe('/groups'));
    expect(xhr.requests.find(request => request.file?.name === 'film.mov')?.aborted).toBe(true);
    await waitFor(() =>
      expect(api.calls(DELETE).map(call => call.params.id)).toEqual([uploadOf(photo, 1).id])
    );
    expect(api.calls(CREATE)).toHaveLength(0);
  });

  it('lets the reader go when no post is waiting', async () => {
    const {user, router} = renderHome();
    await screen.findByRole('textbox', {name: 'Write a post'});
    await user.upload(filePicker(), [localFile('film.mov', 'video/quicktime')]);

    await goToGroups(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/groups'));
    expect(openQuestion()).toBeNull();
  });

  it('asks before leaving changes that are waiting for their files', async () => {
    const {api, user, router} = renderHome([ownPost()]);
    await editWaitingFor(user, localFile('film.mov', 'video/quicktime'));

    await goToGroups(user);
    await user.click(
      within(
        await screen.findByRole('alertdialog', {name: 'Leave without saving?'})
      ).getByRole('button', {name: 'Leave'})
    );

    await waitFor(() => expect(router.state.location.pathname).toBe('/groups'));
    expect(xhr.latest().aborted).toBe(true);
    expect(api.calls(EDIT)).toHaveLength(0);
  });

  it('goes on to the page asked for once waiting changes are saved', async () => {
    const {api, user, router} = renderHome([ownPost()]);
    const film = localFile('film.mov', 'video/quicktime');
    await editWaitingFor(user, film);
    await goToGroups(user);
    await screen.findByRole('alertdialog', {name: 'Leave without saving?'});

    answerUploads([film]);

    await waitFor(() => expect(router.state.location.pathname).toBe('/groups'));
    expect(api.calls(EDIT)[0]?.body).toEqual({attachments: [{id: uploadOf(film, 1).id}]});
  });

  it('stays, and says so, when saving fails after the wait while it asks', async () => {
    const {api, user, router} = renderHome([ownPost()]);
    api.on(EDIT, () => new Response(null, {status: 503}));
    const film = localFile('film.mov', 'video/quicktime');
    await editWaitingFor(user, film);
    await goToGroups(user);
    await screen.findByRole('alertdialog', {name: 'Leave without saving?'});

    answerUploads([film]);

    expect(await screen.findByText(/^Your changes weren’t saved\./)).toBeDefined();
    expect(router.state.location.pathname).toBe('/');
    expect(openQuestion()).toBeNull();
  });

  it('lets the reader go while the changes are saving, the files being there', async () => {
    const {api, user, router} = renderHome([ownPost()]);
    api.on(EDIT, () => new Promise<Response>(() => {}));
    const film = localFile('film.mov', 'video/quicktime');
    await editWaitingFor(user, film);
    answerUploads([film]);
    await waitFor(() => expect(api.calls(EDIT)).toHaveLength(1));

    await goToGroups(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/groups'));
    expect(openQuestion()).toBeNull();
    // The save is attaching the upload: it stays.
    expect(api.calls(DELETE)).toHaveLength(0);
  });
});

describe('a new post with attachments that the server refused', () => {
  it('shows them on the “Not posted” card, and sends them again with the same key', async () => {
    let refuse = true;
    const {api, user} = renderApp('/', {
      routes: {
        'GET /api/v1/groups': () => json({items: [groupSummaryOf(design)], nextCursor: null}),
        'GET /api/v1/groups/:id': () => json(design),
        'GET /api/v1/feed': () => json({items: [], nextCursor: null, seenPostId: null}),
        'POST /api/v1/feed/seen': () => noContent(),
        [CREATE]: request =>
          refuse
            ? problem(422, 'validation_failed', {
                errors: [{field: 'attachments', message: 'Not available yet.'}]
              })
            : created(request)
      }
    });
    const box = await screen.findByRole('textbox', {name: 'Write a post'});
    const photo = localFile('beach.jpg', 'image/jpeg');
    await user.upload(filePicker(), [photo]);
    answerUploads([photo]);
    await screen.findByRole('button', {name: 'Add description to beach.jpg'});
    await user.click(box);
    await user.keyboard(`Beach day${sendShortcut}`);

    const unsent = await screen.findByText('Not posted');
    const card = unsent.closest('article')!;
    expect(within(card).getByText('Not available yet.')).toBeDefined();
    expect(within(card).getByRole('button', {name: 'Image 1 of 1'})).toBeDefined();

    refuse = false;
    await user.click(within(card).getByRole('button', {name: 'Retry'}));

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
    const [first, second] = api.calls(CREATE);
    expect(second?.body).toEqual(first?.body);
    expect(second?.body).toEqual({
      body: 'Beach day',
      attachments: [{id: uploadOf(photo, 1).id, altText: ''}]
    });
    expect(second?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(
      first?.headers.get(IDEMPOTENCY_KEY_HEADER)
    );
  });
});
