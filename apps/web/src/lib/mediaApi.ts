import {
  type ApiProblem,
  type Attachment,
  CLIENT_HEADER,
  type LinkPreview,
  type LinkPreviewRequest,
  type LinkPreviewResponse,
  type Upload
} from '@beacon/core';
import {OFFLINE_MESSAGE, errorMessage} from './errors';
import {formatWait} from './format';
import {ApiProblemError, parseRetryAfter, problemOf} from './http';
import type {MediaHref} from './links';

// Beacon's uploads and link previews (v0.0.4), until the server's OpenAPI contract has them and
// @beacon/api can type these calls. They follow lib/api.ts: same origin, so the session cookie goes
// along; writes name the client (the server's CSRF guard); errors are ApiProblemErrors.

function apiUrl(path: string): string {
  return `${window.location.origin}/api/v1${path}`;
}

const WRITE_HEADERS = {Accept: 'application/json', [CLIENT_HEADER]: 'web'} as const;

async function problemFrom(response: Response): Promise<ApiProblemError> {
  let problem: ApiProblem | undefined;
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null) problem = body as ApiProblem;
  } catch {
    // No problem details: the status says enough.
  }
  return new ApiProblemError(
    response.status,
    problem,
    response.status === 429 ? parseRetryAfter(response.headers.get('Retry-After')) : undefined
  );
}

function problemFromXhr(xhr: XMLHttpRequest): ApiProblemError {
  let problem: ApiProblem | undefined;
  try {
    const body: unknown = JSON.parse(xhr.responseText);
    if (typeof body === 'object' && body !== null) problem = body as ApiProblem;
  } catch {
    // As above.
  }
  return new ApiProblemError(
    xhr.status,
    problem,
    xhr.status === 429 ? parseRetryAfter(xhr.getResponseHeader('Retry-After')) : undefined
  );
}

/** An upload on its way, which can be stopped. */
export interface UploadHandle {
  /**
   * The server's record of the file, once it has it. Rejects with an ApiProblemError when the
   * server refuses it, a TypeError when Beacon can't be reached (as fetch does), or an
   * `AbortError` when `abort` stopped it.
   */
  result: Promise<Upload>;
  abort: () => void;
}

/** Whether `error` is an upload's rejection after it was stopped on purpose. */
export function isUploadAborted(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * Uploads one file (`POST /uploads`, one multipart part named `file`), reporting progress as the
 * fraction sent, from 0 to 1. Through XMLHttpRequest: fetch can't report an upload's progress.
 */
export function uploadFile(file: File, onProgress?: (fraction: number) => void): UploadHandle {
  const xhr = new XMLHttpRequest();
  const result = new Promise<Upload>((resolve, reject) => {
    xhr.open('POST', apiUrl('/uploads'));
    for (const [name, value] of Object.entries(WRITE_HEADERS)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.min(1, event.loaded / event.total));
      }
    };
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(problemFromXhr(xhr));
        return;
      }
      try {
        resolve(JSON.parse(xhr.responseText) as Upload);
      } catch {
        reject(new ApiProblemError(500));
      }
    };
    xhr.onerror = () => reject(new TypeError('The upload couldn’t reach Beacon.'));
    xhr.onabort = () => reject(new DOMException('The upload was stopped.', 'AbortError'));
    const body = new FormData();
    body.append('file', file, file.name);
    xhr.send(body);
  });
  return {result, abort: () => xhr.abort()};
}

/** Why an upload failed, for the reader, and whether trying again could work. */
export function uploadFailure(error: unknown): {message: string; canRetry: boolean} {
  const problem = problemOf(error);
  if (!problem) return {message: OFFLINE_MESSAGE, canRetry: true};
  const fileError = problem.fieldErrors.file;
  switch (problem.status) {
    case 413:
      return {message: 'This file is too large to upload.', canRetry: false};
    case 507:
      return {
        message: 'Beacon has run out of space for uploads. Try again later.',
        canRetry: true
      };
    case 429:
      return {
        message: `You’re uploading quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`,
        canRetry: true
      };
    case 401:
      return {message: 'Your session has ended. Sign in again to upload.', canRetry: false};
  }
  if (problem.code === 'validation_failed' && fileError) {
    return {message: fileError, canRetry: false};
  }
  return {message: errorMessage(error), canRetry: problem.status >= 500};
}

/**
 * Deletes an upload that isn't attached to a post (`DELETE /uploads/{id}`). One that's already
 * gone counts as deleted.
 */
export async function deleteUpload(id: string): Promise<void> {
  const response = await fetch(apiUrl(`/uploads/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers: WRITE_HEADERS
  });
  if (!response.ok && response.status !== 404) throw await problemFrom(response);
}

/**
 * The preview Beacon has, or fetches there and then, for `url` (`POST /link-previews`), or null.
 * Only the server contacts the linked site.
 */
export async function fetchLinkPreview(
  url: string,
  signal?: AbortSignal
): Promise<LinkPreview | null> {
  const request: LinkPreviewRequest = {url};
  const response = await fetch(apiUrl('/link-previews'), {
    method: 'POST',
    headers: {...WRITE_HEADERS, 'Content-Type': 'application/json'},
    body: JSON.stringify(request),
    signal
  });
  if (!response.ok) throw await problemFrom(response);
  const answer = (await response.json()) as LinkPreviewResponse;
  return answer.preview ?? null;
}

/** The address that downloads an attachment (its `full` variant) instead of showing it. */
export function downloadHref(attachment: Pick<Attachment, 'urls'>): MediaHref {
  return `${attachment.urls.full}?download=1` as MediaHref;
}
