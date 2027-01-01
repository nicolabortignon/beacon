// Where the app loads media from, and with which headers. The server gives media as paths
// (`/api/v1/media/{id}/{variant}`); the app prefixes them with the connected server and sends its
// bearer token as a header, because expo-image and expo-file-system can't use cookies. Only paths to
// the server's own media get the token, so a malformed answer can never send it, or a request,
// anywhere else (Beacon makes no third-party calls at runtime). Pure, so it runs in Node tests.

import type { MediaUrls } from '@beacon/core';
import { API_PREFIX, type ApiClient } from '../api';

/** A request expo-image or expo-file-system can make: the full URL and the headers to send. */
export interface MediaRequest {
  readonly uri: string;
  readonly headers: Readonly<Record<string, string>>;
}

const MEDIA_PREFIX = `${API_PREFIX}/media/`;
/** Unreserved characters and percent-escapes only: no query, fragment, backslash, space or control character. */
const SEGMENT = /^[A-Za-z0-9._~%-]+$/;

/** True for a path to the server's media: `/api/v1/media/` and plain segments, without `.` or `..`. */
export function isMediaPath(path: string): boolean {
  if (!path.startsWith(MEDIA_PREFIX)) return false;
  const segments = path.slice(MEDIA_PREFIX.length).split('/');
  return segments.every((segment) => SEGMENT.test(segment) && segment !== '.' && segment !== '..');
}

type MediaClient = Pick<ApiClient, 'baseUrl' | 'authHeaders'>;

/** The request for a media path on the connected server, or null when it isn't one. */
export function mediaRequest(api: MediaClient, path: string): MediaRequest | null {
  if (!isMediaPath(path)) return null;
  return { uri: `${api.baseUrl.replace(/\/+$/, '')}${path}`, headers: api.authHeaders };
}

/** The same, asking the server to send the file as a download (`?download=1`). */
export function downloadRequest(api: MediaClient, path: string): MediaRequest | null {
  const request = mediaRequest(api, path);
  return request === null ? null : { ...request, uri: `${request.uri}?download=1` };
}

/** `thumb` is at most this many pixels on its long side (the plan's variants). */
const THUMB_PX = 400;

/**
 * The variant for a box `boxPx` device pixels across: `thumb` when it fills the box sharply,
 * otherwise `large`, falling back to the next variant up when one is missing (files and some GIFs
 * only have `full`).
 */
export function imagePathFor(urls: MediaUrls, boxPx: number): string {
  if (boxPx <= THUMB_PX && urls.thumb !== null) return urls.thumb;
  return urls.large ?? urls.full;
}
