/**
 * Beacon media API (v0.0.4): uploads, attachments and link previews.
 *
 * Mirrors the contract in docs/plans/2026-12-31-v0.0.4-engagement-media.md. Once the server
 * implements it, a contract check compares these with the types generated from its OpenAPI
 * contract (@beacon/api). All timestamps are RFC 3339 strings; all IDs are UUIDv7 strings.
 */

import type { Block } from './markdown/ast';

/** JPEG, PNG, GIF and WebP uploads become images; everything else is a file, served only as a download. */
export type AttachmentKind = 'image' | 'file';

/** `full`: long side up to 4,096 px; `large`: up to 1,600 px; `thumb`: up to 400 px. Files have `full` only. */
export type MediaVariant = 'full' | 'large' | 'thumb';

/** Paths under the server's origin, such as `/api/v1/media/{id}/large`. Add `?download=1` to download. */
export interface MediaUrls {
  full: string;
  large: string | null;
  thumb: string | null;
}

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  /** The cleaned file name. */
  name: string;
  /** The type the server sniffed; never the one the client sent. */
  contentType: string;
  /** Bytes of the `full` variant. */
  size: number;
  width: number | null;
  height: number | null;
  /** Animated GIF: `full` animates, `large` and `thumb` are stills. */
  animated: boolean;
  /** ThumbHash, base64, for a blurred placeholder while the image loads. */
  placeholder: string | null;
  /** The image's description; '' when there is none. Always '' for files. */
  altText: string;
  urls: MediaUrls;
}

/** `POST /uploads` answers with an unattached attachment (`altText` is ''). */
export type Upload = Attachment;

/** One entry of `attachments` in post create and edit: display order is array order. */
export interface AttachmentInput {
  id: string;
  /** Images only: 0–1,000 code points on one line (300 for an image the body places). */
  altText?: string;
}

export interface LinkPreviewImage {
  url: string;
  width: number;
  height: number;
  placeholder: string | null;
}

/** Fetched and stored by the server; clients never contact the linked site. Render every field as plain text. */
export interface LinkPreview {
  /** The canonical URL of the link; the whole card links here. */
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  image: LinkPreviewImage | null;
}

/** `POST /link-previews` */
export interface LinkPreviewRequest {
  url: string;
}

/** `preview` is null when previews are off, the address isn't allowed, or the site gave nothing usable. */
export interface LinkPreviewResponse {
  preview: LinkPreview | null;
}

export const MEDIA_LIMITS = {
  maxAttachments: 10,
  altTextMaxLength: 1_000,
  /** Composers wait this long after typing stops before asking for a link preview. */
  linkPreviewDebounceMs: 600,
} as const;

/** A post's images, as readers see them: those its body places, then the grid's. */
export interface PostImages {
  /** The image attachments the body places (Beacon Markdown image blocks), in body order, each once. */
  placed: Attachment[];
  /** The post's other images, in display order: the grid below its text. */
  grid: Attachment[];
}

/**
 * Which of a post's images its body places, and which stay in the grid. An image block places an
 * attachment only when it's one of the post's images; the server refuses anything else, but an old
 * post may hold the syntax, and then the block shows its alt text. Files are in neither list. The
 * viewer shows `[...placed, ...grid]`.
 */
export function placedImages(blocks: readonly Block[], attachments: readonly Attachment[]): PostImages {
  const images = new Map<string, Attachment>();
  for (const item of attachments) if (item.kind === 'image') images.set(item.id, item);
  const placed: Attachment[] = [];
  const taken = new Set<string>();
  // A walk of its own rather than the parser's helpers: this module stays free of markdown-it.
  const visit = (block: Block): void => {
    if (block.type === 'quote') block.children.forEach(visit);
    else if (block.type === 'list') for (const item of block.items) item.forEach(visit);
    else if (block.type === 'image') {
      const image = images.get(block.attachmentId);
      if (image === undefined || taken.has(block.attachmentId)) return;
      taken.add(block.attachmentId);
      placed.push(image);
    }
  };
  blocks.forEach(visit);
  return { placed, grid: [...images.values()].filter((image) => !taken.has(image.id)) };
}
