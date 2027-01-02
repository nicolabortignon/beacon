import type {PersonPhoto, Upload, User} from '@beacon/core';
import type {QueryClient} from '@tanstack/react-query';
import {api, contractData} from './api';
import {problemOf} from './http';
import {uploadFailure} from './mediaApi';

// Profile photos (Canopus). Setting one takes two steps: the file goes up as an upload
// (`POST /uploads`, lib/mediaApi.ts's `uploadFile`, for its progress), then
// `PUT /users/me/photo {uploadId}` makes it the photo; the server remakes it as two squares
// cropped from the centre and answers with the person's account. Owners and admins remove
// someone else's with `DELETE /users/{id}/photo`. A photo's paths never change, so a new photo
// is shown by putting its paths wherever the person appears in data already loaded.

/** The image types the server makes photos from, and so the only ones offered. */
export const PHOTO_FILE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;

/**
 * The largest photo the web sends, in MB (MiB, as the server counts): the plan's photo limit, as
 * phone photos are 2 to 12 MB. The server's own upload limit (`BEACON_UPLOAD_MAX_MB`) isn't known
 * here; if it's lower, its 413 says `TOO_LARGE` too.
 */
export const PHOTO_MAX_MB = 20;

/** The smallest side of an image the server makes a photo from, in pixels. */
export const PHOTO_MIN_SIDE = 128;

/** The server's words for a file that isn't an image it takes. */
export const CHOOSE_AN_IMAGE = 'Choose a JPEG, PNG, GIF or WebP image.';

/** The server's words for an image too small to be a photo. */
export const TOO_SMALL = 'Choose a photo at least 128 pixels wide and tall.';

/** What the page says about a file over `PHOTO_MAX_MB`, before or after sending it. */
export const TOO_LARGE = `Choose a photo of ${PHOTO_MAX_MB} MB or less.`;

/**
 * What the page says first when `PUT /users/me/photo` failed without saying whether the photo
 * changed: no answer, or a server error (a proxy's 502 or 504 while the media worker, which can
 * take two minutes, is still making the photo). Followed by the usual words for the failure.
 */
export const PHOTO_MAY_NOT_HAVE_CHANGED = 'Your photo may not have changed.';

/** The photo section's help text. */
export const PHOTO_DESCRIPTION = `JPEG, PNG, GIF or WebP, at least ${PHOTO_MIN_SIDE} pixels square, up to ${PHOTO_MAX_MB} MB. Photos are cropped to a square from the centre.`;

export const photosApi = {
  /** Makes one of your uploads your photo; answers with your account. */
  setMine: (uploadId: string): Promise<User> =>
    contractData(api.PUT('/api/v1/users/me/photo', {body: {uploadId}})),
  /** Removes your photo (also when you have none); answers with your account. */
  removeMine: (): Promise<User> => contractData(api.DELETE('/api/v1/users/me/photo')),
  /** Owners and admins: removes someone else's photo. 404 when it's already gone. */
  removeTheirs: (id: string): Promise<void> =>
    contractData(api.DELETE('/api/v1/users/{id}/photo', {params: {path: {id}}}))
};

/** Why a file can't be sent as a photo, by its type and size, or null. */
export function photoFileRefusal({type, size}: Pick<File, 'type' | 'size'>): string | null {
  if (!(PHOTO_FILE_TYPES as readonly string[]).includes(type)) return CHOOSE_AN_IMAGE;
  if (size > PHOTO_MAX_MB * 1024 * 1024) return TOO_LARGE;
  return null;
}

/**
 * Why an upload can't become a photo, as the server would say (it would refuse it with the same
 * words), or null: it isn't an image, or it's smaller than 128 pixels on a side.
 */
export function photoUploadRefusal(upload: Upload): string | null {
  if (upload.kind !== 'image') return CHOOSE_AN_IMAGE;
  if (Math.min(upload.width ?? 0, upload.height ?? 0) < PHOTO_MIN_SIDE) return TOO_SMALL;
  return null;
}

/** Why a photo wasn't set, for the reader: the server's words about it, if it had any. */
export function photoFailure(error: unknown): string {
  const problem = problemOf(error);
  const aboutThePhoto = problem?.fieldErrors.uploadId;
  if (aboutThePhoto) return aboutThePhoto;
  if (problem?.status === 413) return TOO_LARGE;
  return uploadFailure(error).message;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function samePhoto(a: unknown, b: PersonPhoto | null): boolean {
  if (a === null || b === null || typeof a !== 'object') return a === b;
  const photo = a as Partial<PersonPhoto>;
  return photo.thumb === b.thumb && photo.large === b.large;
}

/**
 * `data` with `photo` on every person in it whose ID is `personId` (anything with that `id` and a
 * `photo`: a UserSummary, a User, a profile, an org chart card). Only what changes is copied; the
 * rest, and `data` itself when nothing does, stay the same objects.
 */
export function withPersonPhoto<T>(data: T, personId: string, photo: PersonPhoto | null): T {
  function replace(node: unknown): unknown {
    if (Array.isArray(node)) {
      let changed = false;
      const next = node.map(item => {
        const replaced = replace(item);
        if (replaced !== item) changed = true;
        return replaced;
      });
      return changed ? next : node;
    }
    if (!isPlainObject(node)) return node;
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node)) {
      const replaced = replace(child);
      if (replaced !== child) changed = true;
      next[key] = replaced;
    }
    if (node.id === personId && 'photo' in node && !samePhoto(node.photo, photo)) {
      next.photo = photo;
      changed = true;
    }
    return changed ? next : node;
  }
  return replace(data) as T;
}

/**
 * Shows `photo` (null: their initials) for the person everywhere the app has already loaded
 * them: the session (the header's account button), profiles, posts, comments, lists, chat. Other
 * people see it on their next fetch, as the server's answers aren't pushed.
 */
export function showPhoto(
  queryClient: QueryClient,
  personId: string,
  photo: PersonPhoto | null
): void {
  for (const query of queryClient.getQueryCache().getAll()) {
    const data: unknown = query.state.data;
    if (data === undefined) continue;
    const changed = withPersonPhoto(data, personId, photo);
    if (changed !== data) queryClient.setQueryData(query.queryKey, changed);
  }
}
