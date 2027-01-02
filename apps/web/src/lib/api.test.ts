import {describe, expect, it} from 'vitest';
import {json, mockApi, problem} from '../test/mockApi';
import {api, contractData, contractResponse} from './api';
import {ApiProblemError} from './http';

describe('contractResponse', () => {
  it('gives the status with the data, for answers whose status says something', async () => {
    mockApi({
      routes: {
        'POST /api/v1/posts/:id/report': () => json({id: 'r1'}, {status: 201}),
        'POST /api/v1/comments/:id/report': () => json({id: 'r2'})
      }
    });

    const created = await contractResponse(
      api.POST('/api/v1/posts/{id}/report', {params: {path: {id: 'p1'}}, body: {reason: 'spam'}})
    );
    const existing = await contractResponse(
      api.POST('/api/v1/comments/{id}/report', {params: {path: {id: 'c1'}}, body: {reason: 'spam'}})
    );

    expect(created).toEqual({data: {id: 'r1'}, status: 201});
    expect(existing).toEqual({data: {id: 'r2'}, status: 200});
  });

  it('rejects an error status with the problem, as contractData does', async () => {
    mockApi({
      routes: {
        'POST /api/v1/posts/:id/report': () =>
          problem(429, 'rate_limited', {}, {'Retry-After': '90'})
      }
    });
    const call = () =>
      api.POST('/api/v1/posts/{id}/report', {params: {path: {id: 'p1'}}, body: {reason: 'spam'}});

    const error = await contractResponse(call()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiProblemError);
    expect((error as ApiProblemError).status).toBe(429);
    expect((error as ApiProblemError).code).toBe('rate_limited');
    expect((error as ApiProblemError).retryAfterSeconds).toBe(90);
    await expect(contractData(call())).rejects.toBeInstanceOf(ApiProblemError);
  });
});
