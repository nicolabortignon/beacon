import {act, renderHook} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  fileFixture,
  imageFixture,
  localFile,
  stubObjectUrls,
  uploadOf
} from '../../test/mediaFixtures';
import {mockApi, noContent} from '../../test/mockApi';
import {mockXhr} from '../../test/mockXhr';
import {useDraftAttachments} from './useDraftAttachments';

const DELETE = 'DELETE /api/v1/uploads/:id';

function setUp(initial?: Parameters<typeof useDraftAttachments>[0]['initial']) {
  const xhr = mockXhr();
  const api = mockApi({routes: {[DELETE]: () => noContent()}});
  const announce = vi.fn();
  const hook = renderHook(() => useDraftAttachments({initial, announce}));
  const items = () => hook.result.current.items;
  /** Settles promise callbacks, which update the state. */
  const settle = () => act(async () => {});
  return {xhr, api, announce, hook, items, settle, current: () => hook.result.current};
}

let objectUrls: ReturnType<typeof stubObjectUrls>;
beforeEach(() => {
  objectUrls = stubObjectUrls();
});

describe('useDraftAttachments', () => {
  it('uploads each file at once, with its progress, and keeps the server’s record', async () => {
    const {xhr, announce, items, settle, current} = setUp();
    const photo = localFile('beach.jpg', 'image/jpeg', 4000);
    const notes = localFile('notes.pdf', 'application/pdf', 2000);

    act(() => current().add([photo, notes]));

    expect(xhr.requests.map(request => request.file?.name)).toEqual(['beach.jpg', 'notes.pdf']);
    const summary = items().map(({name, kind, status, progress}) => ({
      name,
      kind,
      status,
      progress
    }));
    expect(summary).toEqual([
      {name: 'beach.jpg', kind: 'image', status: 'uploading', progress: 0},
      {name: 'notes.pdf', kind: 'file', status: 'uploading', progress: 0}
    ]);
    // Images show straight away, from the reader's own copy.
    expect(items()[0]!.previewUrl).toMatch(/^blob:/);
    expect(items()[1]!.previewUrl).toBeNull();
    expect(current().isUploading).toBe(true);
    expect(announce).toHaveBeenLastCalledWith('Uploading 2 files.');

    act(() => xhr.requests[0]!.progress(2000, 4000));
    expect(items()[0]!.progress).toBe(0.5);
    // Both together: a third of the bytes.
    expect(announce).toHaveBeenLastCalledWith('Uploading 2 files: 25%.');

    const photoUpload = uploadOf(photo, 1);
    xhr.requests[0]!.respond(201, photoUpload);
    await settle();
    expect(items()[0]).toMatchObject({status: 'uploaded', progress: 1, attachment: photoUpload});
    expect(current().isUploading).toBe(true);

    xhr.requests[1]!.respond(201, uploadOf(notes, 2));
    await settle();
    expect(announce).toHaveBeenLastCalledWith('2 files uploaded.');
    expect(current().isUploading).toBe(false);
    expect(current().inputs()).toEqual([
      {id: photoUpload.id, altText: ''},
      {id: uploadOf(notes, 2).id}
    ]);
  });

  it('announces one upload as it goes', async () => {
    const {xhr, announce, settle, current} = setUp();
    const photo = localFile('beach.jpg', 'image/jpeg', 4000);
    act(() => current().add([photo]));

    act(() => xhr.latest().progress(2000, 4000));
    xhr.latest().respond(201, uploadOf(photo, 1));
    await settle();

    expect(announce.mock.calls.map(([message]) => message)).toEqual([
      'Uploading beach.jpg.',
      'beach.jpg: 50% uploaded.',
      'beach.jpg uploaded.'
    ]);
  });

  it('announces several uploads in a few words: each quarter of the whole, then a summary', async () => {
    const {xhr, announce, settle, current} = setUp();
    const files = Array.from({length: 10}, (_, index) =>
      localFile(`p${index}.jpg`, 'image/jpeg', 1000)
    );
    act(() => current().add(files));

    for (const sent of [250, 500, 750, 1000]) {
      act(() => {
        for (const request of xhr.requests) request.progress(sent, 1000);
      });
    }
    xhr.requests.forEach((request, index) => request.respond(201, uploadOf(files[index]!, index)));
    await settle();

    expect(announce.mock.calls.map(([message]) => message)).toEqual([
      'Uploading 10 files.',
      'Uploading 10 files: 25%.',
      'Uploading 10 files: 50%.',
      'Uploading 10 files: 75%.',
      '10 files uploaded.'
    ]);
  });

  it('still says when one of several fails, and counts it in the summary', async () => {
    const {xhr, announce, settle, current} = setUp();
    const files = ['a.jpg', 'b.jpg', 'c.jpg'].map(name => localFile(name, 'image/jpeg'));
    act(() => current().add(files));
    const offline = 'Beacon couldn’t be reached. Check your connection and try again.';

    xhr.requests[0]!.fail();
    await settle();
    expect(announce).toHaveBeenLastCalledWith(`a.jpg wasn’t uploaded. ${offline}`);

    xhr.requests[1]!.respond(201, uploadOf(files[1]!, 2));
    await settle();
    xhr.requests[2]!.fail();
    await settle();

    // The last failure and the summary, together, so neither replaces the other.
    expect(announce).toHaveBeenLastCalledWith(
      `c.jpg wasn’t uploaded. ${offline} 1 of 3 files uploaded.`
    );
  });

  it('counts a file tried again by how it ends, and says when none of several arrived', async () => {
    const {xhr, announce, items, settle, current} = setUp();
    const files = ['a.jpg', 'b.jpg'].map(name => localFile(name, 'image/jpeg'));
    act(() => current().add(files));

    xhr.requests[0]!.respond(503, {type: 'about:blank', title: 'x', status: 503});
    await settle();
    act(() => current().retry(items()[0]!.key));
    xhr.requests[2]!.respond(201, uploadOf(files[0]!, 1));
    xhr.requests[1]!.respond(201, uploadOf(files[1]!, 2));
    await settle();
    expect(announce).toHaveBeenLastCalledWith('2 files uploaded.');

    act(() => current().reset());
    act(() => current().add(files));
    xhr.requests[3]!.fail();
    xhr.requests[4]!.fail();
    await settle();
    expect(announce).toHaveBeenLastCalledWith(
      'b.jpg wasn’t uploaded. Beacon couldn’t be reached. Check your connection and try ' +
        'again. None of the 2 files were uploaded.'
    );
  });

  it('cancels an upload on its way', async () => {
    const {xhr, api, announce, items, settle, current} = setUp();
    act(() => current().add([localFile('big.mov', 'video/quicktime')]));

    act(() => current().cancel(items()[0]!.key));
    await settle();

    expect(xhr.latest().aborted).toBe(true);
    expect(items()).toEqual([]);
    expect(api.calls(DELETE)).toEqual([]);
    expect(announce).toHaveBeenLastCalledWith('Upload of big.mov cancelled.');
  });

  it('deletes an upload that finished just as it was cancelled', async () => {
    const {xhr, api, items, settle, current} = setUp();
    const file = localFile('quick.png', 'image/png');
    act(() => current().add([file]));
    const upload = uploadOf(file, 4);

    // The answer arrives, but the app hasn't handled it yet when Cancel is pressed.
    xhr.latest().respond(201, upload);
    act(() => current().cancel(items()[0]!.key));
    await settle();

    expect(items()).toEqual([]);
    expect(api.calls(DELETE).map(call => call.params.id)).toEqual([upload.id]);
  });

  it('removes an uploaded file, deleting it from the server, and forgets its preview', async () => {
    const {xhr, api, announce, items, settle, current} = setUp();
    const file = localFile('beach.jpg', 'image/jpeg');
    act(() => current().add([file]));
    xhr.latest().respond(201, uploadOf(file, 1));
    await settle();
    const preview = items()[0]!.previewUrl!;

    act(() => current().remove(items()[0]!.key));
    await settle();

    expect(items()).toEqual([]);
    expect(api.calls(DELETE).map(call => call.params.id)).toEqual([uploadOf(file, 1).id]);
    expect(objectUrls.revoked).toContain(preview);
    expect(announce).toHaveBeenLastCalledWith('beach.jpg removed.');
  });

  it('says why an upload failed, and tries again when asked', async () => {
    const {xhr, announce, items, settle, current} = setUp();
    const file = localFile('beach.jpg', 'image/jpeg');
    act(() => current().add([file]));

    xhr.latest().fail();
    await settle();

    expect(items()[0]).toMatchObject({
      status: 'failed',
      error: 'Beacon couldn’t be reached. Check your connection and try again.',
      canRetry: true
    });
    expect(current().hasFailed).toBe(true);
    expect(current().isUploading).toBe(false);
    expect(announce).toHaveBeenLastCalledWith(
      'beach.jpg wasn’t uploaded. Beacon couldn’t be reached. Check your connection and try again.'
    );

    act(() => current().retry(items()[0]!.key));
    expect(xhr.requests).toHaveLength(2);
    expect(items()[0]).toMatchObject({status: 'uploading', error: null});

    xhr.latest().respond(201, uploadOf(file, 1));
    await settle();
    expect(items()[0]!.status).toBe('uploaded');
    expect(current().hasFailed).toBe(false);
  });

  it('doesn’t offer to try again what the server will refuse again', async () => {
    const {xhr, items, settle, current} = setUp();
    act(() => current().add([localFile('huge.zip', 'application/zip')]));

    xhr
      .latest()
      .respond(413, {type: 'about:blank', title: 'x', status: 413, code: 'upload_too_large'});
    await settle();

    expect(items()[0]).toMatchObject({
      status: 'failed',
      error: 'This file is too large to upload.',
      canRetry: false
    });
  });

  it('refuses an empty file without uploading it', () => {
    const {xhr, items, current} = setUp();

    act(() => current().add([localFile('empty.txt', 'text/plain', 0)]));

    expect(xhr.requests).toEqual([]);
    expect(items()[0]).toMatchObject({
      status: 'failed',
      error: 'This file is empty.',
      canRetry: false
    });
  });

  it('takes 10 at most, and says how many were left out', async () => {
    const {xhr, items, settle, current} = setUp();
    const files = (count: number, from: number) =>
      Array.from({length: count}, (_, index) =>
        localFile(`photo-${from + index}.jpg`, 'image/jpeg')
      );

    act(() => current().add(files(8, 1)));
    act(() => current().add(files(4, 9)));

    expect(items()).toHaveLength(10);
    expect(xhr.requests).toHaveLength(10);
    expect(current().notice).toBe('You can attach up to 10 files. 2 weren’t added.');

    act(() => current().add(files(1, 20)));
    expect(current().notice).toBe('You can attach up to 10 files. 1 wasn’t added.');

    act(() => current().remove(items()[0]!.key));
    await settle();
    expect(current().notice).toBeNull();
  });

  it('takes as many as it’s told, when a post’s limit isn’t the one', () => {
    const xhr = mockXhr();
    const hook = renderHook(() => useDraftAttachments({announce: vi.fn(), limit: 2}));
    const files = ['a.jpg', 'b.jpg', 'c.jpg'].map(name => localFile(name, 'image/jpeg'));

    act(() => hook.result.current.add(files));

    expect(hook.result.current.limit).toBe(2);
    expect(hook.result.current.items).toHaveLength(2);
    expect(xhr.requests).toHaveLength(2);
    expect(hook.result.current.notice).toBe('You can attach up to 2 files. 1 wasn’t added.');
    // A post's, otherwise.
    expect(setUp().current().limit).toBe(10);
  });

  it('says which files it took, up to the limit, so the text can place the images', () => {
    const {items, current} = setUp();
    const photos = Array.from({length: 8}, (_, index) =>
      localFile(`photo-${index}.jpg`, 'image/jpeg')
    );
    act(() => void current().add(photos));
    let taken: ReturnType<ReturnType<typeof useDraftAttachments>['add']> = [];

    act(() => {
      taken = current().add([
        localFile('office.png', 'image/png'),
        localFile('agenda.pdf', 'application/pdf'),
        localFile('left-out.jpg', 'image/jpeg')
      ]);
      // Between renders, the list as it is now.
      expect(current().latest().map(item => item.name)).toContain('agenda.pdf');
    });

    expect(taken.map(({name, kind}) => ({name, kind}))).toEqual([
      {name: 'office.png', kind: 'image'},
      {name: 'agenda.pdf', kind: 'file'}
    ]);
    expect(items().slice(8).map(item => item.key)).toEqual(taken.map(item => item.key));
  });

  it('keeps a description for images only, on one line, and sends it trimmed', async () => {
    const {xhr, items, settle, current} = setUp();
    const photo = localFile('beach.jpg', 'image/jpeg');
    act(() => current().add([photo]));
    xhr.latest().respond(201, uploadOf(photo, 1));
    await settle();

    act(() => current().setAltText(items()[0]!.key, '  Waves\non the\tbeach  '));

    expect(items()[0]!.altText).toBe('  Waves on the beach  ');
    expect(current().inputs()).toEqual([
      {id: uploadOf(photo, 1).id, altText: 'Waves on the beach'}
    ]);
    expect(current().attachments()[0]!.altText).toBe('Waves on the beach');
  });

  it('follows the server when an “image” turns out to be a file', async () => {
    const {xhr, items, settle, current} = setUp();
    const disguised = localFile('not-really.png', 'image/png');
    act(() => current().add([disguised]));
    const preview = items()[0]!.previewUrl!;

    xhr.latest().respond(201, fileFixture(1, {name: 'not-really.png', contentType: 'text/html'}));
    await settle();

    expect(items()[0]).toMatchObject({kind: 'file', previewUrl: null});
    expect(objectUrls.revoked).toContain(preview);
    expect(current().inputs()).toEqual([{id: fileFixture(1).id}]);
  });

  it('gives each item a key that no other page makes, as another tab or a reload would', async () => {
    // Image nodes carry the key in Lexical's clipboard, so an image copied in one composer and
    // pasted into another must find none of that one's attachments. A fresh copy of the module is
    // a page of its own.
    vi.resetModules();
    const other = await import('./useDraftAttachments');
    const {items, current} = setUp([imageFixture(1)]);
    const theirs = renderHook(() =>
      other.useDraftAttachments({initial: [imageFixture(1)], announce: vi.fn()})
    );

    act(() => void current().add([localFile('beach.jpg', 'image/jpeg')]));
    act(() => void theirs.result.current.add([localFile('beach.jpg', 'image/jpeg')]));

    const mine = items().map(item => item.key);
    const keys = new Set([...mine, ...theirs.result.current.items.map(item => item.key)]);
    expect(keys.size).toBe(4);
  });

  it('starts from a post’s attachments when editing, and tells when they change', async () => {
    const existing = [imageFixture(1, {altText: 'The canal'}), fileFixture(2)];
    const {api, items, settle, current} = setUp(existing);

    const summary = items().map(({status, isExisting, altText}) => ({status, isExisting, altText}));
    expect(summary).toEqual([
      {status: 'uploaded', isExisting: true, altText: 'The canal'},
      {status: 'uploaded', isExisting: true, altText: ''}
    ]);
    expect(items()[0]!.previewUrl).toBe(existing[0]!.urls.thumb);
    expect(current().isChanged).toBe(false);

    act(() => current().remove(items()[1]!.key));
    await settle();

    // It stays on the server until the edit is saved, and after, for 30 days.
    expect(api.calls(DELETE)).toEqual([]);
    expect(current().isChanged).toBe(true);
    expect(current().inputs()).toEqual([{id: existing[0]!.id, altText: 'The canal'}]);
  });

  it('shows a GIF by the server’s still, never animated', async () => {
    const {xhr, items, settle, current} = setUp();
    const gif = localFile('wave.gif', 'image/gif');
    act(() => current().add([gif]));

    expect(items()[0]).toMatchObject({kind: 'image', previewUrl: null});

    const upload = imageFixture(1, {name: 'wave.gif', contentType: 'image/gif', animated: true});
    xhr.latest().respond(201, upload);
    await settle();

    expect(items()[0]!.previewUrl).toBe(upload.urls.thumb);
  });

  it('stops uploads and forgets previews when the composer goes', () => {
    const {xhr, items, hook, current} = setUp();
    act(() => current().add([localFile('beach.jpg', 'image/jpeg')]));
    const preview = items()[0]!.previewUrl!;

    hook.unmount();

    expect(xhr.latest().aborted).toBe(true);
    expect(objectUrls.revoked).toContain(preview);
  });

  it('leaves its finished uploads when it goes, unless told to delete them', async () => {
    const {xhr, api, hook, settle, current} = setUp();
    const photo = localFile('beach.jpg', 'image/jpeg');
    act(() => current().add([photo]));
    xhr.latest().respond(201, uploadOf(photo, 1));
    await settle();

    hook.unmount();
    await settle();
    expect(api.calls(DELETE)).toEqual([]);

    const draft = renderHook(() => useDraftAttachments({announce: vi.fn(), discardsWhenGone: true}));
    const notes = localFile('notes.pdf', 'application/pdf');
    const film = localFile('film.mov', 'video/quicktime');
    act(() => draft.result.current.add([notes, film]));
    xhr.requests.at(-2)!.respond(201, uploadOf(notes, 2));
    await settle();

    draft.unmount();
    await settle();

    // The finished one is deleted; the one on its way is stopped.
    expect(api.calls(DELETE).map(call => call.params.id)).toEqual([uploadOf(notes, 2).id]);
    expect(xhr.latest().aborted).toBe(true);
  });

  it('starts afresh after posting, leaving the uploads to the post', async () => {
    const {xhr, api, items, settle, current} = setUp();
    const photo = localFile('beach.jpg', 'image/jpeg');
    act(() => current().add([photo]));
    xhr.latest().respond(201, uploadOf(photo, 1));
    await settle();
    const preview = items()[0]!.previewUrl!;

    act(() => current().reset());
    await settle();

    expect(items()).toEqual([]);
    expect(api.calls(DELETE)).toEqual([]);
    expect(objectUrls.revoked).toContain(preview);
  });

  it('has the browser ask before the page closes while files are uploading', async () => {
    const {xhr, settle, current} = setUp();
    /** Whether closing or reloading the page now would ask first. */
    const wouldAsk = () => {
      const event = new Event('beforeunload', {cancelable: true});
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(wouldAsk()).toBe(false);
    const photo = localFile('beach.jpg', 'image/jpeg');

    act(() => current().add([photo]));
    expect(wouldAsk()).toBe(true);

    xhr.latest().respond(201, uploadOf(photo, 1));
    await settle();
    expect(wouldAsk()).toBe(false);
  });

  it('ignores a failure to delete, which the server cleans up after a day', async () => {
    const {xhr, api, items, settle, current} = setUp();
    api.on(DELETE, () => new Response(null, {status: 500}));
    const photo = localFile('beach.jpg', 'image/jpeg');
    act(() => current().add([photo]));
    xhr.latest().respond(201, uploadOf(photo, 1));
    await settle();

    act(() => current().remove(items()[0]!.key));
    await settle();

    expect(items()).toEqual([]);
  });
});
