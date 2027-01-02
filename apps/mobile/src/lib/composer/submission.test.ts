import type { Post } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import type { ApiError, ApiResult } from '../api';
import { apiErrorMessage } from '../messages';
import { postPlaceholders, postViewer } from '../../test/fixtures';
import { NESTING_PROBLEM, ambiguousIndentProblem } from './limits';
import {
  changedSinceUnclear,
  composerStatus,
  createRequest,
  earlierTryWarning,
  editRequest,
  postedDifferently,
  sendFailure,
  sendPost,
  type Attempt,
  type Draft,
} from './submission';

const http = (status: number, extra: Partial<Extract<ApiError, { kind: 'http' }>> = {}): ApiError => ({
  kind: 'http',
  status,
  code: null,
  title: null,
  detail: null,
  fieldErrors: [],
  retryAfterSeconds: null,
  ...extra,
});

const keyRejected = http(422, { code: 'validation_failed', fieldErrors: [{ field: 'Idempotency-Key', message: 'This key was used for another post.' }] });

const created = (groupId: string, body: string): Post => ({
  id: 'p-1',
  group: { id: groupId, name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
  body,
  createdAt: '2026-12-31T09:00:00Z',
  editedAt: null,
  pinned: false,
  ...postPlaceholders(),
  viewer: postViewer({ canEdit: true, canDelete: true }),
});

const photoAttachment: Post['attachments'][number] = {
  id: 'm-1',
  kind: 'image',
  name: 'whiteboard.jpg',
  contentType: 'image/jpeg',
  size: 1000,
  width: 800,
  height: 600,
  animated: false,
  placeholder: null,
  altText: '',
  urls: { full: '/api/v1/media/m-1/full', large: '/api/v1/media/m-1/large', thumb: '/api/v1/media/m-1/thumb' },
};

/** Answers each create call in turn, recording the key it was sent with. */
function server(...answers: ApiResult<Post>[]) {
  const keys: string[] = [];
  const create = vi.fn(async (_groupId: string, _body: string, key: string, _draft?: Draft) => {
    keys.push(key);
    const answer = answers.shift();
    if (answer === undefined) throw new Error('Unexpected request');
    return answer;
  });
  return { create, keys };
}

const keys = () => {
  let count = 0;
  return () => `key-${++count}`;
};

const draft = { groupId: 'g-1', groupName: 'Design', body: 'Hello' };

describe('sendPost', () => {
  it('reuses the key only to retry the same post after an unclear failure', async () => {
    const newKey = keys();
    const first = server({ ok: false, error: { kind: 'timeout' } });
    const failed = await sendPost(first.create, draft, null, newKey);
    expect(failed.unclear).toEqual({ key: 'key-1', groupId: 'g-1', groupName: 'Design', body: 'Hello' });

    const retry = server({ ok: true, data: created('g-1', 'Hello') });
    const sent = await sendPost(retry.create, draft, failed.unclear, newKey);
    expect(retry.keys).toEqual(['key-1']);
    expect(sent.unclear).toBeNull();
  });

  it('counts network errors, server errors and unreadable answers as unclear, and refusals as clear', async () => {
    for (const error of [{ kind: 'network' } as const, http(502), { kind: 'invalid-response', status: 201 } as const]) {
      const outcome = await sendPost(server({ ok: false, error }).create, draft, null, keys());
      expect(outcome.unclear).not.toBeNull();
    }
    for (const error of [http(422, { code: 'validation_failed' }), http(409, { code: 'group_archived' }), http(429), http(403)]) {
      const outcome = await sendPost(server({ ok: false, error }).create, draft, null, keys());
      expect(outcome.unclear).toBeNull();
    }
  });

  it('uses a new key once the body or the group has changed', async () => {
    const unclear: Attempt = { key: 'old', groupId: 'g-1', groupName: 'Design', body: 'Hello' };
    const edited = server({ ok: true, data: created('g-1', 'Hello there') });
    await sendPost(edited.create, { ...draft, body: 'Hello there' }, unclear, keys());
    expect(edited.keys).toEqual(['key-1']);
    const moved = server({ ok: true, data: created('g-2', 'Hello') });
    await sendPost(moved.create, { ...draft, groupId: 'g-2', groupName: 'Research' }, unclear, keys());
    expect(moved.keys).toEqual(['key-1']);
  });

  it('reuses the key for the same poll, and uses a new one once the poll has changed', async () => {
    const poll = { options: ['Tea', 'Coffee'], multipleChoice: false, closesAt: '2027-01-02T12:00:00.000Z' };
    const unclear: Attempt = { key: 'old', groupId: 'g-1', groupName: 'Design', body: 'Hello', poll };
    const same = server({ ok: true, data: created('g-1', 'Hello') });
    await sendPost(same.create, { ...draft, poll: { ...poll } }, unclear, keys());
    expect(same.keys).toEqual(['old']);
    const changed = server({ ok: true, data: created('g-1', 'Hello') });
    await sendPost(changed.create, { ...draft, poll: { ...poll, multipleChoice: true } }, unclear, keys());
    expect(changed.keys).toEqual(['key-1']);
    const dropped = server({ ok: true, data: created('g-1', 'Hello') });
    await sendPost(dropped.create, draft, unclear, keys());
    expect(dropped.keys).toEqual(['key-1']);
  });

  it('keeps the poll with an attempt whose outcome is unclear', async () => {
    const poll = { options: ['Tea', 'Coffee'], multipleChoice: false, closesAt: null };
    const outcome = await sendPost(server({ ok: false, error: { kind: 'network' } }).create, { ...draft, poll }, null, keys());
    expect(outcome.unclear).toEqual({ key: 'key-1', groupId: 'g-1', groupName: 'Design', body: 'Hello', poll });
  });

  it('tries once more with a new key when the server turns the key down', async () => {
    const unclear: Attempt = { key: 'old', groupId: 'g-1', groupName: 'Design', body: 'Hello' };
    const retried = server({ ok: false, error: keyRejected }, { ok: true, data: created('g-1', 'Hello') });
    const outcome = await sendPost(retried.create, draft, unclear, keys());
    expect(retried.keys).toEqual(['old', 'key-1']);
    expect(outcome.result.ok).toBe(true);

    const refusedTwice = server({ ok: false, error: keyRejected }, { ok: false, error: keyRejected });
    const failed = await sendPost(refusedTwice.create, draft, unclear, keys());
    expect(refusedTwice.create).toHaveBeenCalledTimes(2);
    expect(failed.result.ok).toBe(false);
  });
});

describe('sendPost when a retry with the earlier try’s key is refused', () => {
  // The server looks the key up before anything else it checks (posts.rs), but that try may still
  // be on its way: only a refusal of the post itself says it was never created.
  const earlier: Attempt = { ...draft, key: 'key-1' };

  it('keeps that try when the refusal says nothing about it, so the next retry reuses the key', async () => {
    for (const error of [
      http(429, { code: 'rate_limited', retryAfterSeconds: 30 }),
      http(403, { code: 'forbidden' }),
      http(404, { code: 'not_found' }),
      http(409, { code: 'group_archived' }),
    ]) {
      const outcome = await sendPost(server({ ok: false, error }).create, draft, earlier, () => 'fresh');
      expect(outcome.unclear).toEqual(earlier);
    }
  });

  it('retries with the same key after a 429: timeout, then 429, then the same key again', async () => {
    const newKey = keys();
    const answers = server({ ok: false, error: { kind: 'timeout' } }, { ok: false, error: http(429, { code: 'rate_limited' }) }, { ok: true, data: created('g-1', 'Hello') });
    const lost = await sendPost(answers.create, draft, null, newKey);
    const busy = await sendPost(answers.create, draft, lost.unclear, newKey);
    const sent = await sendPost(answers.create, draft, busy.unclear, newKey);
    expect(answers.keys).toEqual(['key-1', 'key-1', 'key-1']);
    expect(sent.unclear).toBeNull();
  });

  it('keeps a poll post’s try the same way', async () => {
    const poll = { options: ['Tea', 'Coffee'], multipleChoice: false, closesAt: null };
    const withPoll: Attempt = { ...earlier, poll };
    const outcome = await sendPost(server({ ok: false, error: http(429, { code: 'rate_limited' }) }).create, { ...draft, poll }, withPoll, () => 'fresh');
    expect(outcome.unclear).toEqual(withPoll);
  });

  it('settles it when the server refuses the post itself: that try never created it', async () => {
    const refused = http(422, { code: 'validation_failed', fieldErrors: [{ field: 'body', message: 'Posts need a visible character.' }] });
    expect((await sendPost(server({ ok: false, error: refused }).create, draft, earlier, () => 'fresh')).unclear).toBeNull();
  });

  it('doesn’t keep it for a different post, which went with a new key', async () => {
    const outcome = await sendPost(server({ ok: false, error: http(429, { code: 'rate_limited' }) }).create, { ...draft, body: 'Changed' }, earlier, () => 'fresh');
    expect(outcome.unclear).toBeNull();
  });
});

describe('sendPost with attachments and the link preview', () => {
  const withPhotos = { ...draft, body: '', attachments: [{ id: 'm-1', altText: 'Whiteboard' }, { id: 'm-2' }], linkPreview: false };

  it('hands the whole draft to create, so the request carries its attachments and setting', async () => {
    const sent = server({ ok: true, data: created('g-1', '') });
    await sendPost(sent.create, withPhotos, null, keys());
    expect(sent.create.mock.calls[0]![3]).toEqual(withPhotos);
  });

  it('reuses the key only for the same attachments, in the same order, with the same descriptions', async () => {
    const newKey = keys();
    const failed = await sendPost(server({ ok: false, error: { kind: 'timeout' } }).create, withPhotos, null, newKey);
    expect(failed.unclear).toEqual({ ...withPhotos, key: 'key-1' });

    const same = server({ ok: true, data: created('g-1', '') });
    await sendPost(same.create, { ...withPhotos }, failed.unclear, newKey);
    expect(same.keys).toEqual(['key-1']);

    for (const changed of [
      { ...withPhotos, attachments: [{ id: 'm-2' }, { id: 'm-1', altText: 'Whiteboard' }] },
      { ...withPhotos, attachments: [{ id: 'm-1', altText: 'Whiteboard, day two' }, { id: 'm-2' }] },
      { ...withPhotos, attachments: [{ id: 'm-1', altText: 'Whiteboard' }] },
      { ...withPhotos, linkPreview: undefined },
    ]) {
      expect(changedSinceUnclear(failed.unclear, changed)).toBe(failed.unclear);
      const other = server({ ok: true, data: created('g-1', '') });
      await sendPost(other.create, changed, failed.unclear, () => 'fresh');
      expect(other.keys).toEqual(['fresh']);
    }
  });
});

describe('the requests the composer sends', () => {
  it('creates a post with attachments and the link preview setting only when there are some', () => {
    expect(createRequest(draft)).toEqual({ body: 'Hello' });
    expect(createRequest({ ...draft, attachments: [] })).toEqual({ body: 'Hello' });
    expect(createRequest({ ...draft, body: '', attachments: [{ id: 'm-1', altText: 'Whiteboard' }, { id: 'm-2' }], linkPreview: false })).toEqual({
      body: '',
      attachments: [{ id: 'm-1', altText: 'Whiteboard' }, { id: 'm-2' }],
      linkPreview: false,
    });
  });

  it('creates a poll post with its poll, and sends no poll when there is none', () => {
    const poll = { options: ['Tea', 'Coffee'], multipleChoice: true, closesAt: '2027-01-08T09:00:00.000Z' };
    expect(createRequest({ ...draft, poll })).toEqual({ body: 'Hello', poll });
    expect(createRequest({ ...draft, poll: null })).toEqual({ body: 'Hello' });
    expect(createRequest({ ...draft, poll: undefined })).toEqual({ body: 'Hello' });
  });

  it('edits only what changed: the body, the whole attachment list, the link preview', () => {
    const unchanged = { body: 'Hello', initialBody: 'Hello\n', attachments: [{ id: 'm-1', altText: '' }], attachmentsChanged: false };
    expect(editRequest({ ...unchanged, body: 'Hello there' })).toEqual({ body: 'Hello there' });
    expect(editRequest({ ...unchanged, attachments: [], attachmentsChanged: true })).toEqual({ attachments: [] });
    expect(editRequest({ ...unchanged, linkPreview: true })).toEqual({ linkPreview: true });
    expect(editRequest({ ...unchanged, body: '', attachments: [{ id: 'm-1', altText: 'Described' }], attachmentsChanged: true, linkPreview: false })).toEqual({
      body: '',
      attachments: [{ id: 'm-1', altText: 'Described' }],
      linkPreview: false,
    });
    expect(editRequest(unchanged)).toEqual({});
  });
});

describe('postedDifferently', () => {
  it('spots a post that isn’t the one sent', () => {
    expect(postedDifferently(draft, created('g-1', 'Hello'))).toBe(false);
    expect(postedDifferently(draft, created('g-1', 'Hello, earlier version'))).toBe(true);
    expect(postedDifferently(draft, created('g-2', 'Hello'))).toBe(true);
  });

  it('ignores differences the server may make to line endings and surrounding space', () => {
    expect(postedDifferently({ ...draft, body: 'One\r\nTwo' }, created('g-1', 'One\nTwo\n'))).toBe(false);
  });

  it('spots an earlier try with other attachments or descriptions', () => {
    const photo = (id: string, altText = '') => ({ ...photoAttachment, id, altText });
    const sent = { ...draft, attachments: [{ id: 'm-1', altText: 'Whiteboard' }] };
    expect(postedDifferently(sent, { ...created('g-1', 'Hello'), attachments: [photo('m-1', 'Whiteboard')] })).toBe(false);
    expect(postedDifferently(sent, { ...created('g-1', 'Hello'), attachments: [photo('m-1', 'Old description')] })).toBe(true);
    expect(postedDifferently(sent, { ...created('g-1', 'Hello'), attachments: [] })).toBe(true);
    expect(postedDifferently(draft, { ...created('g-1', 'Hello'), attachments: [photo('m-9')] })).toBe(true);
  });
});

describe('composerStatus', () => {
  const newPost = { editing: false, initialBody: '', allowed: true };
  const edit = { editing: true, initialBody: 'Hello **team**', allowed: true };

  it('lets a new post be sent once it has text the server will take', () => {
    expect(composerStatus('Hello', newPost)).toMatchObject({ dirty: true, canSend: true });
    expect(composerStatus('   ', newPost)).toMatchObject({ dirty: false, canSend: false });
    expect(composerStatus('Hello', { ...newPost, allowed: false }).canSend).toBe(false);
    expect(composerStatus('x'.repeat(20_001), newPost).canSend).toBe(false);
  });

  it('saves an edit only when it changes the post', () => {
    expect(composerStatus('Hello **team**', edit)).toMatchObject({ dirty: false, canSend: false });
    expect(composerStatus('Hello **everyone**', edit)).toMatchObject({ dirty: true, canSend: true });
  });

  it('counts space around an edit as something to keep, but not as a change to save', () => {
    expect(composerStatus('Hello **team**  ', edit)).toMatchObject({ dirty: true, canSend: false });
  });

  it('shows why the server refused a body like its own checks, until the body changes', () => {
    const rejected = { body: 'Hello', message: NESTING_PROBLEM };
    expect(composerStatus('Hello', { ...newPost, rejected })).toMatchObject({ check: { problem: NESTING_PROBLEM }, dirty: true, canSend: false });
    expect(composerStatus(' Hello\n', { ...newPost, rejected }).canSend).toBe(false);
    expect(composerStatus('Hello there', { ...newPost, rejected })).toMatchObject({ check: { problem: null }, canSend: true });
    expect(composerStatus('Hello **everyone**', { ...edit, rejected: { body: 'Hello **everyone**', message: NESTING_PROBLEM } }).canSend).toBe(false);
  });

  it('lets a post with attachments go without text, and keeps it if the person leaves', () => {
    expect(composerStatus('', { ...newPost, attachmentCount: 1, hasMedia: true })).toMatchObject({ dirty: true, canSend: true });
    expect(composerStatus('  \n', { ...newPost, attachmentCount: 2, hasMedia: true })).toMatchObject({ canSend: true });
    // Photos still on their way make the draft worth keeping, but there's nothing to post yet.
    expect(composerStatus('', { ...newPost, attachmentCount: 0, hasMedia: true })).toMatchObject({ dirty: true, canSend: false });
    expect(composerStatus('x'.repeat(20_001), { ...newPost, attachmentCount: 1, hasMedia: true }).canSend).toBe(false);
  });

  it('saves an edit that only changes attachments, descriptions or the link preview', () => {
    expect(composerStatus('Hello **team**', { ...edit, attachmentCount: 1, otherChanges: true })).toMatchObject({ dirty: true, canSend: true });
    expect(composerStatus('', { ...edit, initialBody: '', attachmentCount: 0, otherChanges: true })).toMatchObject({ dirty: true, canSend: false });
  });

  it('refuses a body nested 20 levels deep before the server sees it', () => {
    const lists = Array.from({ length: 10 }, (_, depth) => `${'  '.repeat(depth)}- level ${depth + 1}`).join('\n');
    expect(composerStatus(lists, newPost)).toMatchObject({ check: { problem: 'Lists and quotes can nest at most 19 levels deep.' }, dirty: true, canSend: false });
  });
});

describe('a failed send', () => {
  const refused = (...fieldErrors: { field: string; message: string }[]) => http(422, { code: 'validation_failed', fieldErrors });

  it('keeps the server’s message about the body to show with it', () => {
    expect(sendFailure(refused({ field: 'body', message: NESTING_PROBLEM }), 'Hello')).toEqual({ rejected: { body: 'Hello', message: NESTING_PROBLEM }, alert: null });
    // The server flags a few more indented lines than the composer: its message shows the same way.
    const indent = ambiguousIndentProblem(2);
    expect(sendFailure(refused({ field: 'body', message: indent }), '> - a\n    - b')).toEqual({ rejected: { body: '> - a\n    - b', message: indent }, alert: null });
  });

  it('shows anything else as an alert', () => {
    const both = sendFailure(refused({ field: 'body', message: NESTING_PROBLEM }, { field: 'groupId', message: 'Choose a group.' }), 'Hello');
    expect(both.rejected).toEqual({ body: 'Hello', message: NESTING_PROBLEM });
    expect(both.alert?.detail).toBe('Choose a group.');
    const forbidden = http(403, { code: 'forbidden' });
    expect(sendFailure(forbidden, 'Hello')).toEqual({ rejected: null, alert: apiErrorMessage(forbidden) });
    expect(sendFailure({ kind: 'network' }, 'Hello')).toEqual({ rejected: null, alert: apiErrorMessage({ kind: 'network' }) });
  });

  it('shows the server’s refusals about images in the text: on the body with the text, on the attachments as an alert', () => {
    const body = '![The reception](attachment:0190a5d0-ac96-774b-bcce-b302099a8059)';
    for (const message of [
      'An image in the text isn’t attached to this post. Attach it, or take it out of the text.',
      'Only images can go in the text. Files stay in the list below the post.',
      'Each image can be in the text only once.',
      'An image you removed is still in the text. Take it out of the text too.',
    ]) {
      expect(sendFailure(refused({ field: 'body', message }), body)).toEqual({ rejected: { body, message }, alert: null });
    }
    const removed = 'An image you removed is still in the text. Take it out of the text too.';
    const onList = sendFailure(refused({ field: 'attachments', message: removed }), body);
    expect(onList.rejected).toBeNull();
    expect(onList.alert?.detail).toBe(removed);
  });
});

describe('warning before a changed retry', () => {
  const unclear: Attempt = { key: 'old', groupId: 'g-1', groupName: 'Design', body: 'Hello' };

  it('applies when the draft changed since a send that may have been posted', () => {
    expect(changedSinceUnclear(null, draft)).toBeNull();
    expect(changedSinceUnclear(unclear, draft)).toBeNull();
    expect(changedSinceUnclear(unclear, { ...draft, body: 'Hello there' })).toBe(unclear);
    expect(changedSinceUnclear(unclear, { ...draft, groupId: 'g-2', groupName: 'Research' })).toBe(unclear);
    expect(changedSinceUnclear(unclear, { ...draft, poll: { options: ['Tea', 'Coffee'], multipleChoice: false, closesAt: null } })).toBe(unclear);
  });

  it('says where the earlier try may have been posted', () => {
    expect(earlierTryWarning(unclear)).toBe('Your earlier try may have been posted in ‘Design’.');
  });
});
