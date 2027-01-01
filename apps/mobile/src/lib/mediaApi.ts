// The media a post carries (v0.0.4), and the calls that make it: attachments and link previews,
// `POST /uploads`, `DELETE /uploads/{id}` and `POST /link-previews`.
//
// Parsing is strict, in the style of groupsApi.ts: a part that is there must be well-formed, or it
// reads as malformed (undefined). Media paths must stay on the Beacon server, because the app sends
// its session token with them.
//
// Paths, request bodies and answers are compiled against the server's OpenAPI contract as generated
// into @beacon/api (./contract.ts), as groupsApi.ts and engagementApi.ts are. Uploads are multipart
// and go through the file system (attachments/native.ts), so they take an injected transport; the
// client's own headers go with them, and their answers are read as every other answer is (api.ts).

import type { components } from '@beacon/api';
import { API_PREFIX, isRecord, type ApiClient, type ApiResult } from './api';
import { contractPath, type RequestJson, type ResponseJson } from './contract';
import { nullableText, nullableWholeNumber, wholeNumber } from './parsing';

type Schemas = components['schemas'];
type Upload = ResponseJson<'/uploads', 'post', 201>;
type LinkPreviewRequest = RequestJson<'/link-previews', 'post'>;
type LinkPreviewResponse = ResponseJson<'/link-previews', 'post'>;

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

/** The answer to `POST /link-previews`, where `preview: null` means the server has none to offer. */
export function parseLinkPreviewResponse(data: unknown): LinkPreviewResponse | undefined {
  if (!isRecord(data) || !('preview' in data)) return undefined;
  if (data.preview === null) return { preview: null };
  const preview = parseLinkPreview(data.preview);
  return preview === undefined ? undefined : { preview };
}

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
      url: `${api.baseUrl.replace(/\/+$/, '')}${API_PREFIX}${contractPath('/uploads')}`,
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
  const headers = new Map(Object.entries(answer.headers).map(([name, value]) => [name.toLowerCase(), value]));
  const read = () => api.readResponse({ status: answer.status, headers: { get: (name) => headers.get(name.toLowerCase()) ?? null }, text: answer.body }, parseAttachment);
  // A caller that has moved on never receives data. If the server kept the file all the same, it's
  // deleted now rather than at its daily clean-up.
  if (signal.aborted) {
    if (answer.status >= 200 && answer.status < 300) {
      const late = read();
      if (late.ok) void deleteUpload(api, late.data.id);
    }
    return { ok: false, error: { kind: 'aborted' } };
  }
  return read();
}

/** `DELETE /uploads/{id}`: removes one of the person's own unattached uploads straight away. */
export function deleteUpload(api: ApiClient, uploadId: string): Promise<ApiResult<void>> {
  return api.request('DELETE', contractPath('/uploads/{id}', { id: uploadId }));
}

// Link previews

/** `POST /link-previews`: the server's preview of a link, from its cache or fetched there and then. */
export function requestLinkPreview(api: ApiClient, url: string, signal?: AbortSignal): Promise<ApiResult<LinkPreviewResponse>> {
  const body: LinkPreviewRequest = { url };
  return api.request('POST', contractPath('/link-previews'), { body, signal, parse: parseLinkPreviewResponse });
}
