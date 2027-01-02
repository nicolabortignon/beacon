import type {Page, Post, SessionResponse, Upload, UserSummary} from '@beacon/core';
import {QueryClient} from '@tanstack/react-query';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {admin, member, owner, postFixture, profileOf, sessionFor, summaryOf} from '../test/fixtures';
import {mockApi, personPhoto, withPhoto} from '../test/mockApi';
import {ApiProblemError} from './http';
import {
  CHOOSE_AN_IMAGE,
  TOO_LARGE,
  TOO_SMALL,
  photoFailure,
  photoFileRefusal,
  photoUploadRefusal,
  photosApi,
  showPhoto,
  withPersonPhoto
} from './photos';

const MB = 1024 * 1024;

function file(type: string, size: number): Pick<File, 'type' | 'size'> {
  return {type, size};
}

function upload(fields: Partial<Upload>): Upload {
  const id = '0192f1e4-0000-7000-8000-000000000001';
  return {
    id,
    kind: 'image',
    name: 'me.jpg',
    contentType: 'image/jpeg',
    size: 1234,
    width: 800,
    height: 600,
    animated: false,
    placeholder: null,
    altText: '',
    urls: {full: `/api/v1/media/${id}/full`, large: null, thumb: null},
    ...fields
  };
}

function refusedWith(field: string, message: string): ApiProblemError {
  return new ApiProblemError(422, {
    type: 'about:blank',
    title: 'validation_failed',
    status: 422,
    code: 'validation_failed',
    errors: [{field, message}]
  });
}

describe('photoFileRefusal', () => {
  it('takes JPEG, PNG, GIF and WebP files up to 20 MB', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/gif', 'image/webp']) {
      expect(photoFileRefusal(file(type, 20 * MB))).toBeNull();
    }
  });

  it('refuses other types and bigger files, in the server’s words where it has them', () => {
    expect(photoFileRefusal(file('image/svg+xml', 1000))).toBe(CHOOSE_AN_IMAGE);
    expect(photoFileRefusal(file('image/heic', 1000))).toBe(CHOOSE_AN_IMAGE);
    expect(photoFileRefusal(file('', 1000))).toBe(CHOOSE_AN_IMAGE);
    expect(photoFileRefusal(file('image/jpeg', 20 * MB + 1))).toBe(TOO_LARGE);
    expect(CHOOSE_AN_IMAGE).toBe('Choose a JPEG, PNG, GIF or WebP image.');
    expect(TOO_LARGE).toBe('Choose a photo of 20 MB or less.');
  });
});

describe('photoUploadRefusal', () => {
  it('takes an image at least 128 pixels on each side', () => {
    expect(photoUploadRefusal(upload({width: 128, height: 128}))).toBeNull();
  });

  it('refuses a file that isn’t an image, or an image too small, as the server would', () => {
    expect(photoUploadRefusal(upload({kind: 'file', width: null, height: null}))).toBe(
      CHOOSE_AN_IMAGE
    );
    expect(photoUploadRefusal(upload({width: 800, height: 127}))).toBe(TOO_SMALL);
    expect(photoUploadRefusal(upload({width: null, height: null}))).toBe(TOO_SMALL);
    expect(TOO_SMALL).toBe('Choose a photo at least 128 pixels wide and tall.');
  });
});

describe('photoFailure', () => {
  it('says what the server said about the photo or the file', () => {
    expect(photoFailure(refusedWith('uploadId', 'This upload isn’t available. Upload the photo again.'))).toBe(
      'This upload isn’t available. Upload the photo again.'
    );
    expect(photoFailure(refusedWith('file', 'This image couldn’t be read.'))).toBe(
      'This image couldn’t be read.'
    );
  });

  it('names the size limit when the file was too large for the server', () => {
    expect(photoFailure(new ApiProblemError(413))).toBe(TOO_LARGE);
  });

  it('passes on the server’s limits and being unreachable, as uploads say them', () => {
    const limited = new ApiProblemError(429, {
      type: 'about:blank',
      title: 'rate_limited',
      status: 429,
      code: 'rate_limited',
      detail: 'You’ve changed your photo 10 times in the last hour. Try again later.'
    });
    expect(photoFailure(limited)).toBe(
      'You’ve changed your photo 10 times in the last hour. Try again later.'
    );
    expect(photoFailure(new TypeError('Failed to fetch'))).toBe(
      'Beacon couldn’t be reached. Check your connection and try again.'
    );
  });
});

describe('photosApi', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sets and removes your photo, answering with your account', async () => {
    const api = mockApi({user: member});

    const set = await photosApi.setMine('0192f1e4-0000-7000-8000-000000000001');
    expect(api.calls('PUT /api/v1/users/me/photo')[0]?.body).toEqual({
      uploadId: '0192f1e4-0000-7000-8000-000000000001'
    });
    expect(set.photo).not.toBeNull();
    const removed = await photosApi.removeMine();
    expect(removed.photo).toBeNull();
    expect(api.calls('DELETE /api/v1/users/me/photo')).toHaveLength(1);
  });

  it('removes someone else’s photo by their ID', async () => {
    const api = mockApi({user: admin});

    await expect(photosApi.removeTheirs(member.id)).resolves.toBeUndefined();
    expect(api.calls('DELETE /api/v1/users/:id/photo')[0]?.params.id).toBe(member.id);
  });
});

describe('withPersonPhoto', () => {
  it('changes the person’s photo wherever they appear, and nothing else', () => {
    const theirs = summaryOf(withPhoto(member, 1));
    const others = summaryOf(owner);
    const page: Page<{user: UserSummary; note: string}> = {
      items: [
        {user: theirs, note: 'a'},
        {user: others, note: 'b'}
      ],
      nextCursor: null
    };

    const changed = withPersonPhoto(page, member.id, personPhoto(2));

    expect(changed.items[0]?.user.photo).toEqual(personPhoto(2));
    expect(changed.items[0]?.note).toBe('a');
    // Untouched parts stay the same objects, so nothing else re-renders.
    expect(changed.items[1]).toBe(page.items[1]);
    expect(page.items[0]?.user.photo).toEqual(personPhoto(1));
  });

  it('leaves data without the person as it was, the same object', () => {
    const page = {items: [summaryOf(owner)], nextCursor: null};

    expect(withPersonPhoto(page, member.id, null)).toBe(page);
    // Something with their ID but no photo (a post, say) isn't a person.
    const notAPerson = {id: member.id, title: 'Hello'};
    expect(withPersonPhoto(notAPerson, member.id, personPhoto(1))).toBe(notAPerson);
  });
});

describe('showPhoto', () => {
  it('shows the new photo in the session, profiles, posts and lists already loaded', () => {
    const queryClient = new QueryClient();
    const me = withPhoto(member, 1);
    const post: Post = postFixture(1, {author: summaryOf(me)});
    queryClient.setQueryData<SessionResponse>(['session'], sessionFor(me));
    queryClient.setQueryData(['users', 'profile', me.id], profileOf(me, {manager: owner}));
    queryClient.setQueryData(['feed'], {pages: [{items: [post], nextCursor: null}], pageParams: [null]});
    const untouched = {items: [summaryOf(owner)], nextCursor: null};
    queryClient.setQueryData(['users', 'directory', ''], untouched);

    showPhoto(queryClient, me.id, personPhoto(2));

    expect(queryClient.getQueryData<SessionResponse>(['session'])?.user.photo).toEqual(personPhoto(2));
    expect(queryClient.getQueryData<{photo: unknown}>(['users', 'profile', me.id])?.photo).toEqual(
      personPhoto(2)
    );
    const feed = queryClient.getQueryData<{pages: {items: Post[]}[]}>(['feed']);
    expect(feed?.pages[0]?.items[0]?.author.photo).toEqual(personPhoto(2));
    expect(queryClient.getQueryData(['users', 'directory', ''])).toBe(untouched);
  });
});
