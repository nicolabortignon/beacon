// Parsing the media a post carries (v0.0.4): attachments and link previews. Strict, in the style of
// groupsApi.ts: a part that is there must be well-formed, or it reads as malformed (undefined). Media
// paths must stay on the Beacon server, because the app sends its session token with them.

import type { components } from '@beacon/api';
import { isRecord } from './api';
import { nullableText, nullableWholeNumber, wholeNumber } from './parsing';

type Schemas = components['schemas'];

/**
 * A path on the Beacon server itself, such as `/api/v1/media/{id}/large`. Never an address on another
 * host, nor anything a URL parser could read as one (`//host`, `/\host`, or `/` with a tab or newline
 * before the next `/`), because media requests carry the session token.
 */
export function serverPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return undefined;
  return /[\s\\]/.test(value) ? undefined : value;
}

function nullableServerPath(value: unknown): string | null | undefined {
  return value === null || value === undefined ? null : serverPath(value);
}

/** An `http` or `https` address: the only kind a link preview opens. */
function webAddress(value: unknown): string | undefined {
  return typeof value === 'string' && /^https?:\/\/\S+$/i.test(value) ? value : undefined;
}

/** A kind from a newer server reads as a file: files are only ever downloaded, never shown inline. */
export function parseAttachmentKind(value: unknown): Schemas['AttachmentKind'] {
  return value === 'image' ? 'image' : 'file';
}

export function parseMediaUrls(data: unknown): Schemas['MediaUrls'] | undefined {
  if (!isRecord(data)) return undefined;
  const full = serverPath(data.full);
  const large = nullableServerPath(data.large);
  const thumb = nullableServerPath(data.thumb);
  return full === undefined || large === undefined || thumb === undefined ? undefined : { full, large, thumb };
}

export function parseAttachment(data: unknown): Schemas['Attachment'] | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.name !== 'string') return undefined;
  if (typeof data.contentType !== 'string' || typeof data.altText !== 'string') return undefined;
  const size = wholeNumber(data.size);
  const width = nullableWholeNumber(data.width);
  const height = nullableWholeNumber(data.height);
  const placeholder = nullableText(data.placeholder);
  const urls = parseMediaUrls(data.urls);
  if (size === undefined || width === undefined || height === undefined || placeholder === undefined || urls === undefined) return undefined;
  return {
    id: data.id,
    kind: parseAttachmentKind(data.kind),
    name: data.name,
    contentType: data.contentType,
    size,
    width,
    height,
    animated: data.animated === true,
    placeholder,
    altText: data.altText,
    urls,
  };
}

export function parseLinkPreviewImage(data: unknown): Schemas['LinkPreviewImage'] | undefined {
  if (!isRecord(data)) return undefined;
  const url = serverPath(data.url);
  const width = wholeNumber(data.width);
  const height = wholeNumber(data.height);
  const placeholder = nullableText(data.placeholder);
  if (url === undefined || width === undefined || height === undefined || placeholder === undefined) return undefined;
  return { url, width, height, placeholder };
}

/** A link preview: an http(s) link, its text as text or null, and an image stored on the server, or null. */
export function parseLinkPreview(data: unknown): Schemas['LinkPreview'] | undefined {
  if (!isRecord(data)) return undefined;
  const url = webAddress(data.url);
  const title = nullableText(data.title);
  const description = nullableText(data.description);
  const siteName = nullableText(data.siteName);
  const image = data.image === null || data.image === undefined ? null : parseLinkPreviewImage(data.image);
  if (url === undefined || title === undefined || description === undefined || siteName === undefined || image === undefined) return undefined;
  return { url, title, description, siteName, image };
}
