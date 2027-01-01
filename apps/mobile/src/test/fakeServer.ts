// A stand-in Beacon server for hook tests: every request waits until the test answers it, inside
// React's act(), and a cancelled request fails as a real one does. Only tests import this file.

import { act } from '@testing-library/react';
import { createApiClient, type ApiClient, type ApiFetch, type HttpMethod } from '../lib/api';

export interface FakeRequest {
  readonly method: HttpMethod;
  /** Without the origin: `/api/v1/me/notifications?limit=20`. */
  readonly path: string;
  readonly body: unknown;
  readonly signal: AbortSignal;
  answer(status: number, body?: unknown): Promise<void>;
}

const ORIGIN = 'https://beacon.example.com';

export function fakeServer(): { readonly api: ApiClient; readonly requests: FakeRequest[]; readonly to: (path: string) => FakeRequest[] } {
  const requests: FakeRequest[] = [];
  const fetch: ApiFetch = (url, init) =>
    new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      requests.push({
        method: init.method,
        path: url.slice(ORIGIN.length),
        body: init.body === undefined ? undefined : JSON.parse(init.body),
        signal: init.signal,
        answer: (status, body) =>
          act(async () => {
            resolve({ status, headers: { get: () => null }, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
          }),
      });
    });
  return {
    api: createApiClient({ baseUrl: ORIGIN, token: 'tok', fetch }),
    requests,
    /** Requests whose path, before any query, is `path` (after `/api/v1`). */
    to: (path) => requests.filter((request) => request.path.split('?')[0] === `/api/v1${path}`),
  };
}
