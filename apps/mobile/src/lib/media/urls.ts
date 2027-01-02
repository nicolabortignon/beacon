// Where the app loads media from, and with which headers. The server gives media as paths
// (`/api/v1/media/{id}/{variant}`); the app prefixes them with the connected server and sends its
// bearer token as a header, because expo-image and expo-file-system can't use cookies. Only paths on
// the server itself get the token (`serverPath`, the same rule the parsers apply), so a malformed
// answer can never send it, or a request, anywhere else: Beacon makes no third-party calls at
// runtime. Pure, so it runs in Node tests.

import type { MediaUrls, PersonPhoto } from '@beacon/core';
import { parsePersonPhoto } from '../accountsApi';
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

/** A profile photo's `thumb` is this many pixels square; `large` is up to 512 (the server's variants). */
const PHOTO_THUMB_PX = 128;
/**
 * How much a `thumb` may be scaled up and still be used: a tenth, which looks the same in a circle
 * this small, so a list row's 44 pt avatar (132 px on a 3× phone) takes the 5 KB thumb, not `large`.
 */
const PHOTO_THUMB_STRETCH = 1.1;

/** A profile photo's variant for an avatar `boxPx` device pixels across: `thumb` up to 128 (and a tenth), otherwise `large`. */
export function photoPathFor(photo: PersonPhoto, boxPx: number): string {
  return boxPx <= PHOTO_THUMB_PX * PHOTO_THUMB_STRETCH ? photo.thumb : photo.large;
}

/** What an avatar `sizePt` points across loads for a person's photo: null without one. */
export type PhotoSource = (photo: PersonPhoto | null | undefined, sizePt: number) => MediaRequest | null;

/** Requests remembered by one photo source before it starts again: a few screens of people. */
const PHOTO_REQUESTS_KEPT = 500;

/**
 * Profile photos on the connected server, for a screen with `pixelRatio` device pixels to the point:
 * the variant each avatar's size needs, with the session's token, and only for a photo's own paths
 * there (`parsePersonPhoto`, checked again here because live chat messages arrive unchecked). The
 * same request object for the same address, so avatars aren't asked to load again each time a list
 * redraws.
 */
export function createPhotoSource(api: MediaClient, pixelRatio: number): PhotoSource {
  const requests = new Map<string, MediaRequest | null>();
  return (photo, sizePt) => {
    const checked = parsePersonPhoto(photo);
    if (checked === null) return null;
    const path = photoPathFor(checked, sizePt * pixelRatio);
    const known = requests.get(path);
    if (known !== undefined) return known;
    if (requests.size >= PHOTO_REQUESTS_KEPT) requests.clear();
    const request = mediaRequest(api, path);
    requests.set(path, request);
    return request;
  };
}
