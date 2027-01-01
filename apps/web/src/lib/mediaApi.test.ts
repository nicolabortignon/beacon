import {CLIENT_HEADER} from '@beacon/core';
import {describe, expect, it, vi} from 'vitest';
import {linkPreviewFixture, localFile, uploadOf} from '../test/mediaFixtures';
import {json, mockApi, noContent, problem} from '../test/mockApi';
import {mockXhr} from '../test/mockXhr';
import {OFFLINE_MESSAGE} from './errors';
import {
  deleteUpload,
  downloadHref,
  fetchLinkPreview,
  isUploadAborted,
  uploadFailure,
  uploadFile
} from './mediaApi';

describe('uploadFile', () => {
  it('sends the file as the one multipart part, naming the client, and reports progress', async () => {
    const xhr = mockXhr();
    const file = localFile('plan.pdf', 'application/pdf', 2048);
    const progress = vi.fn();

    const {result} = uploadFile(file, progress);
    const request = xhr.latest();

    expect(request.method).toBe('POST');
    expect(request.url).toBe(`${window.location.origin}/api/v1/uploads`);
    expect(request.headers[CLIENT_HEADER.toLowerCase()]).toBe('web');
    expect(request.headers.accept).toBe('application/json');
    expect([...request.body!.keys()]).toEqual(['file']);
    expect(request.file?.name).toBe('plan.pdf');
    expect(request.file?.size).toBe(2048);

    request.progress(512, 2048);
    request.progress(2048, 2048);
    expect(progress.mock.calls).toEqual([[0.25], [1]]);

    const upload = uploadOf(file, 1);
    request.respond(201, upload);
    await expect(result).resolves.toEqual(upload);
  });

  it('rejects with the problem the server answered', async () => {
    const xhr = mockXhr();
    const {result} = uploadFile(localFile('huge.bin', 'application/octet-stream'));

    xhr.latest().respond(413, {
      type: 'about:blank',
      title: 'Too large',
      status: 413,
      code: 'upload_too_large'
    });

    await expect(result).rejects.toMatchObject({status: 413});
  });

  it('reads Retry-After when it is asked to slow down', async () => {
    const xhr = mockXhr();
    const {result} = uploadFile(localFile('a.png', 'image/png'));

    xhr
      .latest()
      .respond(
        429,
        {type: 'about:blank', title: 'Slow down', status: 429, code: 'rate_limited'},
        {'Retry-After': '30'}
      );

    await expect(result).rejects.toMatchObject({status: 429, retryAfterSeconds: 30});
  });

  it('rejects as fetch does when Beacon can’t be reached', async () => {
    const xhr = mockXhr();
    const {result} = uploadFile(localFile('a.png', 'image/png'));

    xhr.latest().fail();

    await expect(result).rejects.toBeInstanceOf(TypeError);
  });

  it('stops when aborted, and says so', async () => {
    const xhr = mockXhr();
    const {result, abort} = uploadFile(localFile('a.png', 'image/png'));

    abort();

    expect(xhr.latest().aborted).toBe(true);
    const error = await result.catch((reason: unknown) => reason);
    expect(isUploadAborted(error)).toBe(true);
  });
});

describe('uploadFailure', () => {
  const problemError = async (status: number, body: object, headers = {}) => {
    const xhr = mockXhr();
    const {result} = uploadFile(localFile('a.png', 'image/png'));
    xhr.latest().respond(status, {type: 'about:blank', title: 'x', status, ...body}, headers);
    return result.catch((reason: unknown) => reason);
  };

  it('says why, and whether trying again could help', async () => {
    expect(uploadFailure(await problemError(413, {code: 'upload_too_large'}))).toEqual({
      message: 'This file is too large to upload.',
      canRetry: false
    });
    expect(uploadFailure(await problemError(507, {code: 'storage_full'}))).toEqual({
      message: 'Beacon has run out of space for uploads. Try again later.',
      canRetry: true
    });
    expect(
      uploadFailure(
        await problemError(422, {
          code: 'validation_failed',
          errors: [{field: 'file', message: 'This image couldn’t be read. Try another file.'}]
        })
      )
    ).toEqual({message: 'This image couldn’t be read. Try another file.', canRetry: false});
    expect(
      uploadFailure(await problemError(429, {code: 'rate_limited'}, {'Retry-After': '20'}))
    ).toEqual({message: 'You’re uploading quickly. Try again in 20 seconds.', canRetry: true});
    expect(uploadFailure(await problemError(503, {}))).toEqual({
      message: 'Beacon ran into a problem. Try again in a moment.',
      canRetry: true
    });
    expect(uploadFailure(new TypeError('offline'))).toEqual({
      message: OFFLINE_MESSAGE,
      canRetry: true
    });
  });
  it('says in the server’s words why it won’t take more at once, or is busy with images', async () => {
    const photos =
      "You're sending a lot of photos at once. Wait for some to finish, then try again.";
    expect(
      uploadFailure(
        await problemError(429, {code: 'rate_limited', detail: photos}, {'Retry-After': '15'})
      )
    ).toEqual({message: photos, canRetry: true});
    const busy = 'The server is busy processing other images. Try again in 30 seconds.';
    expect(
      uploadFailure(await problemError(503, {code: 'busy', detail: busy}, {'Retry-After': '30'}))
    ).toEqual({message: busy, canRetry: true});
    // Without the server's words, the app says the same in its own.
    expect(uploadFailure(await problemError(503, {code: 'busy'}, {'Retry-After': '30'}))).toEqual({
      message: 'The server is busy processing other images. Try again in 30 seconds.',
      canRetry: true
    });
  });
});

describe('deleteUpload', () => {
  it('deletes the upload, naming the client', async () => {
    const api = mockApi({routes: {'DELETE /api/v1/uploads/:id': () => noContent()}});

    await deleteUpload('0190a5d4-0000-7000-d000-000000000001');

    const [call] = api.calls('DELETE /api/v1/uploads/:id');
    expect(call?.params.id).toBe('0190a5d4-0000-7000-d000-000000000001');
    expect(call?.headers.get(CLIENT_HEADER)).toBe('web');
  });

  it('counts an upload that is already gone as deleted', async () => {
    mockApi({routes: {'DELETE /api/v1/uploads/:id': () => problem(404, 'not_found')}});

    await expect(deleteUpload('gone')).resolves.toBeUndefined();
  });

  it('rejects when the server couldn’t delete it', async () => {
    mockApi({routes: {'DELETE /api/v1/uploads/:id': () => new Response(null, {status: 500})}});

    await expect(deleteUpload('x')).rejects.toMatchObject({status: 500});
  });
});

describe('fetchLinkPreview', () => {
  it('asks Beacon, never the site, and answers with its preview', async () => {
    const preview = linkPreviewFixture();
    const api = mockApi({routes: {'POST /api/v1/link-previews': () => json({preview})}});

    await expect(fetchLinkPreview('https://news.example/a')).resolves.toEqual(preview);

    const [call] = api.calls('POST /api/v1/link-previews');
    expect(call?.body).toEqual({url: 'https://news.example/a'});
    expect(call?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(call?.headers.get('Content-Type')).toBe('application/json');
    expect(api.requests.every(request => request.url.origin === window.location.origin)).toBe(
      true
    );
  });

  it('answers null when there is no preview', async () => {
    mockApi({routes: {'POST /api/v1/link-previews': () => json({preview: null})}});

    await expect(fetchLinkPreview('https://10.0.0.1/')).resolves.toBeNull();
  });

  it('rejects with the problem the server answered', async () => {
    mockApi({routes: {'POST /api/v1/link-previews': () => problem(429, 'rate_limited')}});

    await expect(fetchLinkPreview('https://news.example/a')).rejects.toMatchObject({
      status: 429
    });
  });
});

describe('downloadHref', () => {
  it('asks for the full variant as a download', () => {
    expect(downloadHref({urls: {full: '/api/v1/media/abc/full', large: null, thumb: null}})).toBe(
      '/api/v1/media/abc/full?download=1'
    );
  });
});
