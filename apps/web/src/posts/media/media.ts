import type {Attachment, MediaVariant} from '@beacon/core';
import {thumbHashToDataURL} from 'thumbhash';

// Helpers for showing a post's media: placeholders, the image grid's layout, variant sizes, file
// sizes and icons. Nothing here renders.

/**
 * Whether an image may load from `src`: Beacon's own server (this origin), the reader's own copy
 * (`blob:`, which has this page's origin) or a drawn placeholder (`data:image/`). Nothing else, so
 * a post can never make the browser contact another site. The address is read as the browser
 * reads it, which drops tabs and line breaks (so `/\t/elsewhere.example` is another site).
 */
export function isLocalSource(src: string): boolean {
  if (src.trim() === '') return false;
  let url: URL;
  try {
    url = new URL(src, window.location.origin);
  } catch {
    return false;
  }
  if (url.protocol === 'data:') return /^data:image\//i.test(url.href);
  return url.origin === window.location.origin;
}

/**
 * A blurred stand-in for an image while it loads: its ThumbHash (base64), drawn as a PNG data
 * URL, or null when there's none or it can't be read. Drawn here, so it loads nothing.
 */
export function placeholderUrl(thumbHash: string | null | undefined): string | null {
  if (!thumbHash) return null;
  try {
    const binary = atob(thumbHash.replace(/-/g, '+').replace(/_/g, '/'));
    // A ThumbHash has 5 bytes of header and at least a few of detail.
    if (binary.length < 6) return null;
    return thumbHashToDataURL(Uint8Array.from(binary, character => character.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** How a post's images are laid out: one, two side by side, one and two stacked, or two by two. */
export type GridKind = 'none' | 'single' | 'pair' | 'triple' | 'quad';

export interface GridCell {
  /** Which image, in the post's order. */
  index: number;
  /** `large` for big cells, `thumb` for small ones. */
  variant: Extract<MediaVariant, 'large' | 'thumb'>;
  /** On the last cell, how many images there are beyond it (0 when none). */
  more: number;
}

/** Which images show, where and at what size, for `count` images. */
export function gridLayout(count: number): {kind: GridKind; cells: GridCell[]} {
  const cell = (index: number, variant: GridCell['variant'], more = 0): GridCell => ({
    index,
    variant,
    more
  });
  switch (count) {
    case 0:
      return {kind: 'none', cells: []};
    case 1:
      return {kind: 'single', cells: [cell(0, 'large')]};
    case 2:
      return {kind: 'pair', cells: [cell(0, 'large'), cell(1, 'large')]};
    case 3:
      return {kind: 'triple', cells: [cell(0, 'large'), cell(1, 'thumb'), cell(2, 'thumb')]};
    default:
      return {
        kind: 'quad',
        cells: [0, 1, 2, 3].map(index => cell(index, 'thumb', index === 3 ? count - 4 : 0))
      };
  }
}

/** The longest side of each variant, in pixels. The server never scales an image up. */
const VARIANT_LIMITS: Record<MediaVariant, number> = {full: 4096, large: 1600, thumb: 400};

function variantScale(size: {width: number; height: number}, variant: MediaVariant): number {
  return Math.min(1, VARIANT_LIMITS[variant] / Math.max(size.width, size.height, 1));
}

/** The width of an image's `variant`, from the size of the image as uploaded. */
export function variantWidth(size: {width: number; height: number}, variant: MediaVariant): number {
  return Math.round(size.width * variantScale(size, variant));
}

/** The height of an image's `variant`, from the size of the image as uploaded. */
export function variantHeight(
  size: {width: number; height: number},
  variant: MediaVariant
): number {
  return Math.round(size.height * variantScale(size, variant));
}

/** The URL of `variant` of an image, falling back to a larger one the server has. */
export function imageSrc(image: Pick<Attachment, 'urls'>, variant: MediaVariant): string {
  const {full, large, thumb} = image.urls;
  if (variant === 'thumb') return thumb ?? large ?? full;
  if (variant === 'large') return large ?? full;
  return full;
}

const sizeNumber = new Intl.NumberFormat('en-GB', {maximumFractionDigits: 1});
const wholeNumber = new Intl.NumberFormat('en-GB', {maximumFractionDigits: 0});

/** "999 bytes", "15 KB", "2.4 MB": decimal units, as file managers show them. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1000) return `${wholeNumber.format(bytes)} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${(value < 10 ? sizeNumber : wholeNumber).format(value)} ${units[unit]}`;
}

/** The kinds of file that have an icon of their own. */
export type FileIconName =
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'archive'
  | 'image'
  | 'video'
  | 'audio'
  | 'code'
  | 'file';

const BY_EXTENSION: Record<string, FileIconName> = {
  pdf: 'document',
  doc: 'document',
  docx: 'document',
  odt: 'document',
  rtf: 'document',
  txt: 'document',
  md: 'document',
  pages: 'document',
  xls: 'spreadsheet',
  xlsx: 'spreadsheet',
  ods: 'spreadsheet',
  csv: 'spreadsheet',
  tsv: 'spreadsheet',
  numbers: 'spreadsheet',
  ppt: 'presentation',
  pptx: 'presentation',
  odp: 'presentation',
  key: 'presentation',
  zip: 'archive',
  gz: 'archive',
  tgz: 'archive',
  '7z': 'archive',
  rar: 'archive',
  tar: 'archive',
  heic: 'image',
  svg: 'image',
  tif: 'image',
  tiff: 'image',
  psd: 'image',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
  mp3: 'audio',
  m4a: 'audio',
  wav: 'audio',
  flac: 'audio',
  ogg: 'audio',
  js: 'code',
  ts: 'code',
  json: 'code',
  py: 'code',
  rs: 'code',
  go: 'code',
  java: 'code',
  html: 'code',
  css: 'code',
  sh: 'code',
  sql: 'code',
  yaml: 'code',
  yml: 'code'
};

/** The icon for a file, by the type the server sniffed, then by its name's extension. */
export function fileIconName(contentType: string, name: string): FileIconName {
  const type = contentType.toLowerCase();
  if (type === 'application/pdf' || type.startsWith('text/plain')) return 'document';
  if (type.includes('spreadsheet') || type.includes('ms-excel') || type === 'text/csv') {
    return 'spreadsheet';
  }
  if (type.includes('presentation') || type.includes('powerpoint')) return 'presentation';
  if (type.includes('wordprocessing') || type === 'application/msword') return 'document';
  if (/zip|compressed|x-tar|gzip|x-7z|x-rar/.test(type)) return 'archive';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return (extension && BY_EXTENSION[extension]) || 'file';
}
