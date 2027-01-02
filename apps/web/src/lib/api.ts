import {createApiClient} from '@beacon/api';
import {type ApiProblem, CLIENT_HEADER} from '@beacon/core';
import {ApiProblemError, parseRetryAfter, UNSAFE_METHODS} from './http';

/**
 * Client for the Beacon server, which serves this app and its API from the same origin. Paths,
 * parameters, bodies and answers are typed from the server's OpenAPI contract (@beacon/api).
 */
export const api = createApiClient({baseUrl: window.location.origin});

// Every request from the web app goes through here: the session cookie goes with it (same origin),
// and writes name the client, which the server requires of cookie-authenticated POST, PUT, PATCH
// and DELETE (its CSRF guard).
api.use({
  onRequest({request}) {
    request.headers.set('Accept', 'application/json');
    if (UNSAFE_METHODS.has(request.method)) request.headers.set(CLIENT_HEADER, 'web');
    return request;
  }
});

/**
 * The data of an answer from `api` (`undefined` for 204 No Content), or, for an error status, an
 * `ApiProblemError` with the problem the server sent. Failures to reach the server reject as
 * fetch's do.
 */
export async function contractData<T>(
  call: Promise<{data?: T; error?: unknown; response: Response}>
): Promise<T> {
  return (await contractResponse(call)).data;
}

/**
 * As `contractData`, with the answer's status, for the few answers whose status says something
 * the data doesn't: a report that was already made answers `200`, a new one `201`.
 */
export async function contractResponse<T>(
  call: Promise<{data?: T; error?: unknown; response: Response}>
): Promise<{data: T; status: number}> {
  const {data, error, response} = await call;
  if (!response.ok) {
    throw new ApiProblemError(
      response.status,
      typeof error === 'object' && error !== null ? (error as ApiProblem) : undefined,
      response.status === 429 || response.status === 503
        ? parseRetryAfter(response.headers.get('Retry-After'))
        : undefined
    );
  }
  return {data: data as T, status: response.status};
}
