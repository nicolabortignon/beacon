import {CLIENT_HEADER, IDEMPOTENCY_KEY_HEADER} from '@beacon/core';
import {describe, expect, it, vi} from 'vitest';
import {json, mockApi, noContent, problem} from '../test/mockApi';
import {engagementApi} from './engagementApi';
import {ApiProblemError} from './http';

const POST = '0190a5d3-0000-7000-c000-000000000001';
const COMMENT = '0190a5d3-0000-7000-d000-000000000001';
const OPTION = '0190a5d3-0000-7000-e000-000000000001';

const summary = {
  counts: {like: 1, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0},
  total: 1,
  viewerReaction: 'like'
};

describe('engagementApi', () => {
  it('asks for a page of comments, older pages by cursor', async () => {
    const api = mockApi({
      routes: {
        'GET /api/v1/posts/:id/comments': () => json({items: [], olderCursor: null, total: 0})
      }
    });

    await engagementApi.comments(POST, {});
    await engagementApi.comments(POST, {before: 'abc', limit: 10});

    const [first, second] = api.calls('GET /api/v1/posts/:id/comments');
    expect(first?.params.id).toBe(POST);
    expect(first?.url.search).toBe('');
    expect(second?.url.searchParams.get('before')).toBe('abc');
    expect(second?.url.searchParams.get('limit')).toBe('10');
    expect(first?.headers.get('Accept')).toBe('application/json');
  });

  it('creates a comment with its Idempotency-Key and the CSRF header', async () => {
    const api = mockApi({
      routes: {'POST /api/v1/posts/:id/comments': () => json({id: COMMENT}, {status: 201})}
    });

    const created = await engagementApi.createComment(
      POST,
      {body: 'Nice!', parentId: null},
      '0123456789abcdef0123456789abcdef'
    );

    expect(created).toEqual({id: COMMENT});
    const [request] = api.calls('POST /api/v1/posts/:id/comments');
    expect(request?.body).toEqual({body: 'Nice!', parentId: null});
    expect(request?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe('0123456789abcdef0123456789abcdef');
    expect(request?.headers.get(CLIENT_HEADER)).toBe('web');
    expect(request?.headers.get('Content-Type')).toBe('application/json');
  });

  it('loads replies, edits and deletes comments', async () => {
    const api = mockApi({
      routes: {
        'GET /api/v1/comments/:id/replies': () => json({items: [], nextCursor: null}),
        'PATCH /api/v1/comments/:id': ({body}) => json({id: COMMENT, ...(body as object)}),
        'DELETE /api/v1/comments/:id': () => noContent()
      }
    });

    await engagementApi.replies(COMMENT, {cursor: 'next', limit: 5});
    expect(await engagementApi.editComment(COMMENT, {body: 'Edited'})).toEqual({
      id: COMMENT,
      body: 'Edited'
    });
    expect(await engagementApi.deleteComment(COMMENT)).toBeUndefined();

    const [replies] = api.calls('GET /api/v1/comments/:id/replies');
    expect(replies?.url.searchParams.get('cursor')).toBe('next');
    expect(replies?.url.searchParams.get('limit')).toBe('5');
    expect(api.calls('DELETE /api/v1/comments/:id')[0]?.params.id).toBe(COMMENT);
  });

  it('sets and clears reactions on posts and comments', async () => {
    const api = mockApi({
      routes: {
        'PUT /api/v1/posts/:id/reaction': () => json(summary),
        'DELETE /api/v1/posts/:id/reaction': () => json({...summary, viewerReaction: null}),
        'PUT /api/v1/comments/:id/reaction': () => json(summary),
        'DELETE /api/v1/comments/:id/reaction': () => json(summary)
      }
    });

    expect(await engagementApi.setReaction({kind: 'post', id: POST}, 'love')).toEqual(summary);
    await engagementApi.clearReaction({kind: 'post', id: POST});
    await engagementApi.setReaction({kind: 'comment', id: COMMENT}, 'thanks');
    await engagementApi.clearReaction({kind: 'comment', id: COMMENT});

    expect(api.calls('PUT /api/v1/posts/:id/reaction')[0]?.body).toEqual({type: 'love'});
    expect(api.calls('DELETE /api/v1/posts/:id/reaction')).toHaveLength(1);
    expect(api.calls('PUT /api/v1/comments/:id/reaction')[0]?.body).toEqual({type: 'thanks'});
    expect(api.calls('DELETE /api/v1/comments/:id/reaction')[0]?.params.id).toBe(COMMENT);
  });

  it('lists who reacted, filtered by type', async () => {
    const api = mockApi({
      routes: {
        'GET /api/v1/posts/:id/reactions': () => json({items: [], nextCursor: null}),
        'GET /api/v1/comments/:id/reactions': () => json({items: [], nextCursor: null})
      }
    });

    await engagementApi.reactors({kind: 'post', id: POST}, {type: 'celebrate', cursor: 'c2'});
    await engagementApi.reactors({kind: 'comment', id: COMMENT}, {});

    const [post] = api.calls('GET /api/v1/posts/:id/reactions');
    expect(post?.url.searchParams.get('type')).toBe('celebrate');
    expect(post?.url.searchParams.get('cursor')).toBe('c2');
    expect(api.calls('GET /api/v1/comments/:id/reactions')[0]?.url.search).toBe('');
  });

  it('reports views and lists who has seen a post', async () => {
    const api = mockApi({
      routes: {
        'POST /api/v1/post-views': () => noContent(),
        'GET /api/v1/posts/:id/seen-by': () => json({items: [], nextCursor: null, total: 0})
      }
    });

    await engagementApi.reportViews([POST]);
    await engagementApi.seenBy(POST, {cursor: 'c3'});

    expect(api.calls('POST /api/v1/post-views')[0]?.body).toEqual({postIds: [POST]});
    expect(api.calls('GET /api/v1/posts/:id/seen-by')[0]?.url.searchParams.get('cursor')).toBe(
      'c3'
    );
  });

  it('reports views with keepalive when asked, so they survive the page being hidden', async () => {
    const fetch = vi.fn(async () => new Response(null, {status: 204}));
    vi.stubGlobal('fetch', fetch);

    await engagementApi.reportViews([POST], {keepalive: true});

    const [input, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(input)).toBe(`${window.location.origin}/api/v1/post-views`);
    expect(init.keepalive).toBe(true);
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get(CLIENT_HEADER)).toBe('web');
  });

  it('votes, withdraws, closes polls and lists voters', async () => {
    const poll = {options: [], multipleChoice: false, closesAt: null, closedAt: null};
    const api = mockApi({
      routes: {
        'PUT /api/v1/posts/:id/poll/votes': () => json(poll),
        'DELETE /api/v1/posts/:id/poll/votes': () => json(poll),
        'POST /api/v1/posts/:id/poll/close': () => json(poll),
        'GET /api/v1/posts/:id/poll/options/:optionId/voters': () =>
          json({items: [], nextCursor: null})
      }
    });

    expect(await engagementApi.vote(POST, [OPTION])).toEqual(poll);
    await engagementApi.withdrawVote(POST);
    await engagementApi.closePoll(POST);
    await engagementApi.voters(POST, OPTION, {limit: 20});

    expect(api.calls('PUT /api/v1/posts/:id/poll/votes')[0]?.body).toEqual({optionIds: [OPTION]});
    expect(api.calls('DELETE /api/v1/posts/:id/poll/votes')).toHaveLength(1);
    expect(api.calls('POST /api/v1/posts/:id/poll/close')[0]?.headers.get(CLIENT_HEADER)).toBe(
      'web'
    );
    const [voters] = api.calls('GET /api/v1/posts/:id/poll/options/:optionId/voters');
    expect(voters?.params).toEqual({id: POST, optionId: OPTION});
    expect(voters?.url.searchParams.get('limit')).toBe('20');
  });

  it('turns problem responses into ApiProblemErrors, with field errors and Retry-After', async () => {
    mockApi({
      routes: {
        'POST /api/v1/posts/:id/comments': () =>
          problem(422, 'validation_failed', {errors: [{field: 'body', message: 'Too long.'}]}),
        'PUT /api/v1/posts/:id/reaction': () =>
          problem(429, 'rate_limited', {}, {'Retry-After': '12'})
      }
    });

    const refused = await engagementApi
      .createComment(POST, {body: 'x'}, '0123456789abcdef0123456789abcdef')
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApiProblemError);
    expect((refused as ApiProblemError).status).toBe(422);
    expect((refused as ApiProblemError).fieldErrors).toEqual({body: 'Too long.'});

    const limited = await engagementApi
      .setReaction({kind: 'post', id: POST}, 'like')
      .catch((error: unknown) => error);
    expect((limited as ApiProblemError).code).toBe('rate_limited');
    expect((limited as ApiProblemError).retryAfterSeconds).toBe(12);
  });

  it('keeps the status of errors without a problem body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Bad gateway', {status: 502}))
    );

    const error = await engagementApi.comments(POST, {}).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiProblemError);
    expect((error as ApiProblemError).status).toBe(502);
    expect((error as ApiProblemError).problem).toBeUndefined();
  });

  it('encodes IDs in paths', async () => {
    const api = mockApi({
      routes: {'DELETE /api/v1/comments/:id': () => noContent()}
    });

    await engagementApi.deleteComment('a/b');

    expect(api.requests[0]?.path).toBe('/api/v1/comments/a%2Fb');
  });
});
