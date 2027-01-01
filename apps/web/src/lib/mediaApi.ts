import {
  type ApiProblem,
  type Attachment,
  CLIENT_HEADER,
  type LinkPreview,
  type Upload
} from '@beacon/core';
import {api, contractData} from './api';
import {OFFLINE_MESSAGE, errorMessage} from './errors';
import {formatWait} from './format';
import {ApiProblemError, parseRetryAfter, problemOf} from './http';
import type {MediaHref} from './links';

// Beacon's uploads and link previews (v0.0.4). Deleting an upload and asking for a link preview go
// through the generated client (lib/api.ts), typed from the server's OpenAPI contract. Uploading goes
// through XMLHttpRequest, because fetch can't report an upload's progress; it follows lib/api.ts all
// the same: same origin, so the session cookie goes along; it names the client (the server's CSRF
// guard); and its errors are ApiProblemErrors.

const UPLOAD_URL = `${window.location.origin}/api/v1/uploads`;

const WRITE_HEADERS = {Accept: 'application/json', [CLIENT_HEADER]: 'web'} as const;

function problemFromXhr(xhr: XMLHttpRequest): ApiProblemError {
  let problem: ApiProblem | undefined;
  try {
    const body: unknown = JSON.parse(xhr.responseText);
    if (typeof body === 'object' && body !== null) problem = body as ApiProblem;
  } catch {
    // No problem details: the status says enough.
  }
  return new ApiProblemError(
    xhr.status,
    problem,
    xhr.status === 429 || xhr.status === 503
      ? parseRetryAfter(xhr.getResponseHeader('Retry-After'))
      : undefined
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
    xhr.open('POST', UPLOAD_URL);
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
    // The server says which limit it is: too many a minute, or too much from one person at once.
    case 429:
      return {
        message:
          problem.problem?.detail ??
          `You’re uploading quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`,
        canRetry: true
      };
    case 503:
      if (problem.code === 'busy') {
        return {
          message:
            problem.problem?.detail ??
            `The server is busy processing other images. Try again ${formatWait(problem.retryAfterSeconds)}.`,
          canRetry: true
        };
      }
      break;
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
  try {
    await contractData(api.DELETE('/api/v1/uploads/{id}', {params: {path: {id}}}));
  } catch (error) {
    if (!(error instanceof ApiProblemError && error.status === 404)) throw error;
  }
}

/**
 * The preview Beacon has, or fetches there and then, for `url` (`POST /link-previews`), or null.
 * Only the server contacts the linked site.
 */
export async function fetchLinkPreview(
  url: string,
  signal?: AbortSignal
): Promise<LinkPreview | null> {
  const answer = await contractData(api.POST('/api/v1/link-previews', {body: {url}, signal}));
  return answer.preview ?? null;
}

/** The address that downloads an attachment (its `full` variant) instead of showing it. */
export function downloadHref(attachment: Pick<Attachment, 'urls'>): MediaHref {
  return `${attachment.urls.full}?download=1` as MediaHref;
}
