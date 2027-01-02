// Where the app loads media from, and with which headers. The server gives media as paths
// (`/api/v1/media/{id}/{variant}`); the app prefixes them with the connected server and sends its
// bearer token as a header, because expo-image and expo-file-system can't use cookies. Only paths on
// the server itself get the token (`serverPath`, the same rule the parsers apply), so a malformed
// answer can never send it, or a request, anywhere else: Beacon makes no third-party calls at
// runtime. Pure, so it runs in Node tests.

import type { MediaUrls } from '@beacon/core';
import type { ApiClient } from '../api';
import { serverPath } from '../mediaApi';

/** A request expo-image or expo-file-system can make: the full URL and the headers to send. */
export interface MediaRequest {
  readonly uri: string;
  readonly headers: Readonly<Record<string, string>>;
}

type MediaClient = Pick<ApiClient, 'baseUrl' | 'authHeaders'>;

/** The request for a media path on the connected server, or null when it isn't a path there. */
export function mediaRequest(api: MediaClient, path: string): MediaRequest | null {
  const onServer = serverPath(path);
  if (onServer === undefined) return null;
  return { uri: `${api.baseUrl.replace(/\/+$/, '')}${onServer}`, headers: api.authHeaders };
}

/** The same, asking the server to send the file as a download (`?download=1`). */
export function downloadRequest(api: MediaClient, path: string): MediaRequest | null {
  const request = mediaRequest(api, path);
  if (request === null) return null;
  return { ...request, uri: `${request.uri}${request.uri.includes('?') ? '&' : '?'}download=1` };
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
  return largeImagePath(urls);
}

/** The `large` variant, as an image placed in a post's text uses, or `full` when there is none. */
export function largeImagePath(urls: MediaUrls): string {
  return urls.large ?? urls.full;
}
