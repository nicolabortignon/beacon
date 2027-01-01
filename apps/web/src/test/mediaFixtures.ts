import type {Attachment, LinkPreview, Upload} from '@beacon/core';

// Invented media: images, files and link previews, as the server describes them.

/** Media IDs grow with `n`, as UUIDv7s grow with time. */
export function mediaId(n: number): string {
  return `0190a5d4-0000-7000-d000-${String(n).padStart(12, '0')}`;
}

function urlsOf(id: string, kind: Attachment['kind']): Attachment['urls'] {
  const base = `/api/v1/media/${id}`;
  return kind === 'image'
    ? {full: `${base}/full`, large: `${base}/large`, thumb: `${base}/thumb`}
    : {full: `${base}/full`, large: null, thumb: null};
}

/** A processed image: 1,600 by 1,200 unless `fields` says otherwise. */
export function imageFixture(n: number, fields: Partial<Attachment> = {}): Attachment {
  const id = fields.id ?? mediaId(n);
  return {
    id,
    kind: 'image',
    name: `photo-${n}.jpg`,
    contentType: 'image/jpeg',
    size: 250_000 + n,
    width: 1600,
    height: 1200,
    animated: false,
    placeholder: null,
    altText: '',
    urls: urlsOf(id, 'image'),
    ...fields
  };
}

/** `count` images, numbered from `from`. */
export function imagesFixture(count: number, from = 1): Attachment[] {
  return Array.from({length: count}, (_, index) => imageFixture(from + index));
}

/** A file, served only as a download: a PDF unless `fields` says otherwise. */
export function fileFixture(n: number, fields: Partial<Attachment> = {}): Attachment {
  const id = fields.id ?? mediaId(n);
  return {
    id,
    kind: 'file',
    name: `report-${n}.pdf`,
    contentType: 'application/pdf',
    size: 2_400_000,
    width: null,
    height: null,
    animated: false,
    placeholder: null,
    altText: '',
    urls: urlsOf(id, 'file'),
    ...fields
  };
}

/** The server's answer to an upload of `file`: an image for JPEG, PNG, GIF and WebP. */
export function uploadOf(file: File, n: number): Upload {
  const isImage = /^image\/(jpeg|png|gif|webp)$/.test(file.type);
  return isImage
    ? imageFixture(n, {name: file.name, contentType: file.type, size: file.size})
    : fileFixture(n, {
        name: file.name,
        contentType: file.type || 'application/octet-stream',
        size: file.size
      });
}

/** A file as the reader picks it: `bytes` long, of `type`. */
export function localFile(name: string, type: string, bytes = 1024): File {
  return new File([new Uint8Array(bytes)], name, {type});
}

export function linkPreviewFixture(fields: Partial<LinkPreview> = {}): LinkPreview {
  return {
    url: 'https://news.example/articles/office-move',
    title: 'Northwind moves to Leeds',
    description: 'The new office opens in March, with room for every team.',
    siteName: 'Example News',
    image: {
      url: `/api/v1/media/${mediaId(900)}/large`,
      width: 1200,
      height: 630,
      placeholder: null
    },
    ...fields
  };
}

/**
 * Gives `URL.createObjectURL` (which jsdom lacks) a stand-in that names each file, and records
 * which previews were revoked.
 */
export function stubObjectUrls() {
  const revoked: string[] = [];
  let count = 0;
  // As browsers make them: the page's origin, then an ID (here naming the file).
  const createObjectURL = (blob: Blob) =>
    `blob:${window.location.origin}/${++count}-${blob instanceof File ? blob.name : 'blob'}`;
  const revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  Object.defineProperty(URL, 'createObjectURL', {configurable: true, value: createObjectURL});
  Object.defineProperty(URL, 'revokeObjectURL', {configurable: true, value: revokeObjectURL});
  return {revoked};
}
