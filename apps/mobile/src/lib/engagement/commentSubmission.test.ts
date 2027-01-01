import type { Comment } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import type { ApiError, ApiResult } from '../api';
import { EARLIER_COMMENT_WARNING, commentChangedSinceUnclear, commentFailure, sendComment, type CommentDraft } from './commentSubmission';

const created = (id: string): ApiResult<Comment> => ({ ok: true, data: { id } as Comment });
const http = (status: number, code: string | null = null, fieldErrors: { field: string; message: string }[] = []): ApiError =>
  ({ kind: 'http', status, code, title: null, detail: null, fieldErrors, retryAfterSeconds: null }) as ApiError;
const failed = (error: ApiError): ApiResult<Comment> => ({ ok: false, error });

const draft: CommentDraft = { postId: 'p-1', body: 'Nice work', parentId: null };

type Create = (draft: CommentDraft, key: string) => Promise<ApiResult<Comment>>;

function keys() {
  let n = 0;
  return () => `key-${++n}`;
}

describe('sendComment', () => {
  it('sends each new comment with a new key', async () => {
    const create = vi.fn<Create>(async () => created('c-1'));
    const newKey = keys();
    const first = await sendComment(create, draft, null, newKey);
    const second = await sendComment(create, { ...draft, body: 'Another' }, null, newKey);
    expect(create.mock.calls.map((call) => call[1])).toEqual(['key-1', 'key-2']);
    expect(first).toEqual({ result: created('c-1'), unclear: null });
    expect(second.unclear).toBeNull();
  });

  it('keeps the attempt when it’s unclear whether the comment was created, and retries it with the same key', async () => {
    const create = vi.fn<Create>();
    create.mockResolvedValueOnce(failed({ kind: 'timeout' })).mockResolvedValueOnce(created('c-1'));
    const newKey = keys();
    const lost = await sendComment(create, draft, null, newKey);
    expect(lost.unclear).toEqual({ ...draft, key: 'key-1' });
    const retried = await sendComment(create, draft, lost.unclear, newKey);
    expect(create.mock.calls[1]![1]).toBe('key-1');
    expect(retried).toEqual({ result: created('c-1'), unclear: null });
  });

  it('uses a new key when the retry is a different comment or goes under another parent', async () => {
    const create = vi.fn<Create>(async () => created('c-2'));
    const unclear = { ...draft, key: 'old-key' };
    await sendComment(create, { ...draft, body: 'Changed' }, unclear, () => 'fresh-1');
    await sendComment(create, { ...draft, parentId: 'c-1' }, unclear, () => 'fresh-2');
    expect(create.mock.calls.map((call) => call[1])).toEqual(['fresh-1', 'fresh-2']);
  });

  it('tries once more with a new key when the server turns the key down', async () => {
    const create = vi.fn<Create>();
    create.mockResolvedValueOnce(failed(http(422, 'validation_failed', [{ field: 'Idempotency-Key', message: 'Used for another comment.' }]))).mockResolvedValueOnce(created('c-3'));
    const outcome = await sendComment(create, draft, { ...draft, key: 'reused' }, () => 'fresh');
    expect(create.mock.calls.map((call) => call[1])).toEqual(['reused', 'fresh']);
    expect(outcome.result).toEqual(created('c-3'));
  });

  it('forgets the attempt when the server clearly refused the comment', async () => {
    const outcome = await sendComment(async () => failed(http(403, 'forbidden')), draft, null, () => 'k');
    expect(outcome.unclear).toBeNull();
  });

  describe('after a try that may have created the comment', () => {
    const earlier = { ...draft, key: 'key-1' };

    it('keeps that try when a retry with its key is refused without an answer about it, so the next one reuses the key', async () => {
      for (const refusal of [{ ...http(429, 'rate_limited'), retryAfterSeconds: 30 } as ApiError, http(403, 'forbidden'), http(409, 'group_archived'), http(404, 'not_found')]) {
        const outcome = await sendComment(async () => failed(refusal), draft, earlier, () => 'fresh');
        expect(outcome.unclear).toEqual(earlier);
      }
    });

    it('retries with the same key again after a 429: timeout, then 429, then the same key', async () => {
      const create = vi.fn<Create>();
      create
        .mockResolvedValueOnce(failed({ kind: 'timeout' }))
        .mockResolvedValueOnce(failed(http(429, 'rate_limited')))
        .mockResolvedValueOnce(created('c-1'));
      const newKey = keys();
      const lost = await sendComment(create, draft, null, newKey);
      const busy = await sendComment(create, draft, lost.unclear, newKey);
      await sendComment(create, draft, busy.unclear, newKey);
      expect(create.mock.calls.map((call) => call[1])).toEqual(['key-1', 'key-1', 'key-1']);
    });

    it('settles it when the server refuses the body itself: that comment was never created', async () => {
      const refused = failed(http(422, 'validation_failed', [{ field: 'body', message: 'Comments can be up to 8,000 characters.' }]));
      expect((await sendComment(async () => refused, draft, earlier, () => 'fresh')).unclear).toBeNull();
    });

    it('doesn’t keep it for a different comment, which went with a new key', async () => {
      const outcome = await sendComment(async () => failed(http(429, 'rate_limited')), { ...draft, body: 'Changed' }, earlier, () => 'fresh');
      expect(outcome.unclear).toBeNull();
    });
  });
});

describe('commentChangedSinceUnclear', () => {
  const earlier = { ...draft, key: 'key-1' };

  it('is null when there was no unclear try, or the comment is the same one', () => {
    expect(commentChangedSinceUnclear(null, draft)).toBeNull();
    expect(commentChangedSinceUnclear(earlier, draft)).toBeNull();
  });

  it('is the earlier try when the text or the parent changed, with a warning to show first', () => {
    expect(commentChangedSinceUnclear(earlier, { ...draft, body: 'Changed' })).toBe(earlier);
    expect(commentChangedSinceUnclear(earlier, { ...draft, parentId: 'c-1' })).toBe(earlier);
    expect(EARLIER_COMMENT_WARNING).toBe('Your earlier try may have been sent. If it was, both will be posted.');
  });
});

describe('commentFailure', () => {
  it('offers to try again when the comment may not have reached the server', () => {
    expect(commentFailure({ kind: 'network' }, 'Hi')).toMatchObject({ retryable: true, rejected: null, message: { title: "Can't reach the server" } });
    expect(commentFailure(http(503), 'Hi').retryable).toBe(true);
    expect(commentFailure({ ...http(429, 'rate_limited'), retryAfterSeconds: 30 } as ApiError, 'Hi')).toMatchObject({
      retryable: true,
      message: { title: 'Too many attempts', detail: 'Try again in 30 seconds.' },
    });
  });

  it('keeps the server’s words about the body, for the comment bar to show while the text is unchanged', () => {
    const failure = commentFailure(http(422, 'validation_failed', [{ field: 'body', message: 'Comments need a visible character.' }]), 'Hi');
    expect(failure).toMatchObject({ retryable: false, rejected: { body: 'Hi', message: 'Comments need a visible character.' } });
  });

  it('explains why a comment can’t be sent any more, without offering to try again', () => {
    expect(commentFailure(http(422, 'validation_failed', [{ field: 'parentId', message: 'Not found.' }]), 'Hi')).toMatchObject({
      retryable: false,
      message: { title: 'The comment you’re replying to was deleted' },
    });
    expect(commentFailure(http(409, 'group_archived'), 'Hi')).toMatchObject({ retryable: false, message: { title: 'This group is archived' } });
    expect(commentFailure(http(403, 'forbidden'), 'Hi')).toMatchObject({ retryable: false, message: { title: 'You can’t comment on this post' } });
    expect(commentFailure(http(404, 'not_found'), 'Hi')).toMatchObject({ retryable: false, message: { title: 'This post isn’t available any more' } });
  });
});
