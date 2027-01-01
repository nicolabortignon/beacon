// Typed calls for uploads and link previews (v0.0.4): `POST /uploads`, `DELETE /uploads/{id}` and
// `POST /link-previews`. Uploads are multipart and go through the file system (see
// attachments/native.ts), so they take an injected transport; the client's own headers go with them
// and their answers are read as every other answer is (api.ts). Every answer is parsed strictly
// before screens see it: anything malformed is refused, and media URLs must be paths to the server's
// own media (media/urls.ts), so nothing can point the app at another host.
//
// These paths aren't in the generated contract yet (the media server track adds them), so they're
// written out here instead of going through contractPath.

import type { Attachment, AttachmentKind, LinkPreview, LinkPreviewImage, LinkPreviewRequest, LinkPreviewResponse, MediaUrls, Upload } from '@beacon/core';
import { API_PREFIX, isRecord, type ApiClient, type ApiResult } from './api';
import { isMediaPath } from './media/urls';
import { nullableText } from './parsing';

export const UPLOADS_PATH = '/uploads';
export const LINK_PREVIEWS_PATH = '/link-previews';

// Uploads

/** A file on the device, ready to send: the transport names the part after its file name. */
export interface UploadSource {
  readonly uri: string;
  readonly mimeType: string;
}

/** What the transport sends: one multipart part named `file`, with these headers. */
export interface UploadTransferRequest {
  readonly url: string;
  readonly fileUri: string;
  readonly mimeType: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Bytes sent so far and in total, multipart framing included. */
  readonly onProgress: (sent: number, total: number) => void;
  readonly signal: AbortSignal;
}

/** The answer to an upload, whatever its status. Rejects when no answer came (or it was cancelled). */
export type UploadTransport = (request: UploadTransferRequest) => Promise<{
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}>;

export interface UploadOptions {
  /** 0–1. */
  readonly onProgress?: (fraction: number) => void;
  readonly signal: AbortSignal;
}

/**
 * `POST /uploads`: sends one file and answers with its unattached upload. Refusals keep their status
 * (`413` too large, `507` storage full, `422` with the server's message on `file`, `429` with
 * `Retry-After`).
 */
export async function uploadAttachment(api: ApiClient, transport: UploadTransport, source: UploadSource, options: UploadOptions): Promise<ApiResult<Upload>> {
  const { signal, onProgress } = options;
  if (signal.aborted) return { ok: false, error: { kind: 'aborted' } };
  let answer: Awaited<ReturnType<UploadTransport>>;
  try {
    answer = await transport({
      url: `${api.baseUrl.replace(/\/+$/, '')}${API_PREFIX}${UPLOADS_PATH}`,
      fileUri: source.uri,
      mimeType: source.mimeType,
      headers: { Accept: 'application/json', ...api.authHeaders },
      onProgress: (sent, total) => {
        if (total > 0) onProgress?.(Math.min(1, Math.max(0, sent / total)));
      },
      signal,
    });
  } catch {
    return { ok: false, error: signal.aborted ? { kind: 'aborted' } : { kind: 'network' } };
  }
  // A caller that has moved on never receives data.
  if (signal.aborted) return { ok: false, error: { kind: 'aborted' } };
  const headers = new Map(Object.entries(answer.headers).map(([name, value]) => [name.toLowerCase(), value]));
  return api.readResponse({ status: answer.status, headers: { get: (name) => headers.get(name.toLowerCase()) ?? null }, text: answer.body }, parseAttachment);
}

/** `DELETE /uploads/{id}`: removes one of the person's own unattached uploads straight away. */
export function deleteUpload(api: ApiClient, uploadId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', `${UPLOADS_PATH}/${encodeURIComponent(uploadId)}`);
}

// Link previews

/** `POST /link-previews`: the server's preview of a link, from its cache or fetched there and then. */
export function requestLinkPreview(api: ApiClient, url: string, signal?: AbortSignal): Promise<ApiResult<LinkPreviewResponse>> {
  const body: LinkPreviewRequest = { url };
  return api.request('POST', LINK_PREVIEWS_PATH, { body, signal, parse: parseLinkPreviewResponse });
}

// Parsing: strict, so a malformed record is refused instead of shown half-right.

const KINDS: readonly string[] = ['image', 'file'] satisfies AttachmentKind[];

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isDimension = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

function nullableDimension(value: unknown): number | null | undefined {
  if (value === null) return null;
  return isDimension(value) ? value : undefined;
}

function nullableMediaPath(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === 'string' && isMediaPath(value) ? value : undefined;
}

function parseMediaUrls(data: unknown): MediaUrls | undefined {
  if (!isRecord(data) || typeof data.full !== 'string' || !isMediaPath(data.full)) return undefined;
  const large = nullableMediaPath(data.large);
  const thumb = nullableMediaPath(data.thumb);
  if (large === undefined || thumb === undefined) return undefined;
  return { full: data.full, large, thumb };
}

/** An attachment or upload exactly as the contract describes it, or undefined. */
export function parseAttachment(data: unknown): Attachment | undefined {
  if (!isRecord(data)) return undefined;
  const { id, kind, name, contentType, size, animated, altText } = data;
  if (typeof id !== 'string' || id === '' || typeof kind !== 'string' || !KINDS.includes(kind)) return undefined;
  if (typeof name !== 'string' || typeof contentType !== 'string' || !isCount(size)) return undefined;
  if (typeof animated !== 'boolean' || typeof altText !== 'string') return undefined;
  const width = nullableDimension(data.width);
  const height = nullableDimension(data.height);
  const placeholder = data.placeholder === null ? null : typeof data.placeholder === 'string' ? data.placeholder : undefined;
  const urls = parseMediaUrls(data.urls);
  if (width === undefined || height === undefined || placeholder === undefined || urls === undefined) return undefined;
  return { id, kind: kind as AttachmentKind, name, contentType, size, width, height, animated, placeholder, altText, urls };
}

/** Whitespace and control or format characters, which browsers drop or which disguise a link. */
const UNSAFE_CHARACTER = /[\s\p{Cc}\p{Cf}]/u;

/** True for an absolute http(s) URL with nothing hidden in it: the only links a preview card opens. */
export function isWebUrl(value: string): boolean {
  return /^https?:\/\/[^/?#]/i.test(value) && !UNSAFE_CHARACTER.test(value);
}

function parseLinkPreviewImage(data: unknown): LinkPreviewImage | null | undefined {
  if (data === null) return null;
  if (!isRecord(data) || typeof data.url !== 'string' || !isMediaPath(data.url)) return undefined;
  if (!isDimension(data.width) || !isDimension(data.height)) return undefined;
  const placeholder = data.placeholder === null ? null : typeof data.placeholder === 'string' ? data.placeholder : undefined;
  if (placeholder === undefined) return undefined;
  return { url: data.url, width: data.width, height: data.height, placeholder };
}

/** A link preview as the contract describes it, linking only to an http(s) address; or undefined. */
export function parseLinkPreview(data: unknown): LinkPreview | undefined {
  if (!isRecord(data) || typeof data.url !== 'string' || !isWebUrl(data.url)) return undefined;
  const title = nullableText(data.title);
  const description = nullableText(data.description);
  const siteName = nullableText(data.siteName);
  const image = parseLinkPreviewImage(data.image ?? null);
  if (title === undefined || description === undefined || siteName === undefined || image === undefined) return undefined;
  return { url: data.url, title, description, siteName, image };
}

/** `{preview}`, where null means the server has no preview to offer. */
export function parseLinkPreviewResponse(data: unknown): LinkPreviewResponse | undefined {
  if (!isRecord(data) || !('preview' in data)) return undefined;
  if (data.preview === null) return { preview: null };
  const preview = parseLinkPreview(data.preview);
  return preview === undefined ? undefined : { preview };
}
