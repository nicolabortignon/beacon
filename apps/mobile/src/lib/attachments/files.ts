// File names, types and sizes for attachments. Pure, so it runs in Node tests.

/** The server keeps names to this many code points (the plan's cleaning rule). */
export const MAX_FILE_NAME_LENGTH = 200;

/** Control characters, and the bidi overrides and isolates that can disguise a name (U+202A–U+202E, U+2066–U+2069). */
const HIDDEN = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu;

/** The extension with its dot (`.pdf`), or '' when there is none. A leading dot alone isn't one. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

/**
 * A name to upload a file under: the server names the attachment after the multipart part's file
 * name, which the platform writes into a header as it is. So no control characters or bidi
 * controls, no path separators (replaced with `_`) and no double quotes (replaced with `'`), at most
 * 200 code points with the extension kept, and `fallback` when nothing is left. A name made only of
 * dots counts as nothing: as a file's name on the device, `.` or `..` would be a folder.
 */
export function uploadFileName(name: string | null | undefined, fallback: string): string {
  const cleaned = (name ?? '').normalize('NFC').replace(HIDDEN, '').replace(/[/\\]/g, '_').replace(/"/g, "'").trim();
  const characters = Array.from(cleaned);
  let shortened = cleaned;
  if (characters.length > MAX_FILE_NAME_LENGTH) {
    const extension = Array.from(extensionOf(cleaned));
    const keep = extension.length < MAX_FILE_NAME_LENGTH / 2 ? extension : [];
    shortened = characters.slice(0, MAX_FILE_NAME_LENGTH - keep.length).join('') + keep.join('');
  }
  return /^\.*$/.test(shortened) ? fallback : shortened;
}

/** `IMG_0001.HEIC` with `jpg` is `IMG_0001.jpg`; a name without an extension gains one. */
export function withExtension(name: string, extension: string): string {
  const current = extensionOf(name);
  return `${current === '' ? name : name.slice(0, -current.length)}.${extension}`;
}

/** The image formats the server keeps as images; anything else becomes a file (the plan's sniffing rule). */
const IMAGE_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);

/**
 * True when a photo must become a JPEG on the device before it's sent: HEIC and every other format
 * the server wouldn't keep as an image. JPEG, PNG, GIF and WebP go as they are, so animated GIFs
 * stay animated. The type reported for the bytes wins over the name, because Android names its copy
 * of a HEIC photo `.jpeg`.
 */
export function needsJpegConversion(mimeType: string | null | undefined, name: string | null | undefined): boolean {
  if (mimeType !== undefined && mimeType !== null && mimeType !== '') return !IMAGE_TYPES.has(mimeType.toLowerCase());
  return !IMAGE_EXTENSIONS.has(extensionOf(name ?? '').toLowerCase());
}

export type FileTypeIcon = 'pdf' | 'document' | 'spreadsheet' | 'presentation' | 'archive' | 'video' | 'audio' | 'image' | 'text' | 'file';

export interface FileType {
  readonly icon: FileTypeIcon;
  /** Read out before the file's name, e.g. "PDF, Quarterly report.pdf". */
  readonly label: string;
}

const LABELS: Readonly<Record<FileTypeIcon, string>> = {
  pdf: 'PDF',
  document: 'Document',
  spreadsheet: 'Spreadsheet',
  presentation: 'Presentation',
  archive: 'Archive',
  video: 'Video',
  audio: 'Audio',
  image: 'Image',
  text: 'Text',
  file: 'File',
};

const BY_EXTENSION: Readonly<Record<string, FileTypeIcon>> = {
  pdf: 'pdf',
  doc: 'document',
  docx: 'document',
  odt: 'document',
  rtf: 'document',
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
  '7z': 'archive',
  rar: 'archive',
  tar: 'archive',
  gz: 'archive',
  tgz: 'archive',
  bz2: 'archive',
  mp4: 'video',
  mov: 'video',
  m4v: 'video',
  webm: 'video',
  mkv: 'video',
  avi: 'video',
  mp3: 'audio',
  m4a: 'audio',
  wav: 'audio',
  aac: 'audio',
  ogg: 'audio',
  flac: 'audio',
  svg: 'image',
  heic: 'image',
  heif: 'image',
  tif: 'image',
  tiff: 'image',
  bmp: 'image',
  txt: 'text',
  md: 'text',
  log: 'text',
  json: 'text',
};

function iconForType(contentType: string): FileTypeIcon | null {
  const type = contentType.toLowerCase().split(';')[0]!.trim();
  if (type === 'application/pdf') return 'pdf';
  if (type === 'text/csv' || type.includes('spreadsheet') || type.includes('ms-excel') || type.includes('numbers')) return 'spreadsheet';
  if (type.includes('presentation') || type.includes('powerpoint') || type.includes('keynote')) return 'presentation';
  if (type.includes('wordprocessing') || type === 'application/msword' || type.includes('opendocument.text') || type === 'application/rtf') return 'document';
  if (/zip|compressed|x-tar|gzip|x-bzip|vnd\.rar/.test(type)) return 'archive';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('text/') || type === 'application/json') return 'text';
  return null;
}

/** The icon and spoken type of a file: from the type the server sniffed, then from its name. */
export function fileTypeFor(contentType: string, name: string): FileType {
  const extension = extensionOf(name).slice(1).toLowerCase();
  const icon = iconForType(contentType) ?? BY_EXTENSION[extension] ?? 'file';
  return { icon, label: LABELS[icon] };
}

const UNITS = [
  { short: 'KB', one: 'kilobyte', many: 'kilobytes' },
  { short: 'MB', one: 'megabyte', many: 'megabytes' },
  { short: 'GB', one: 'gigabyte', many: 'gigabytes' },
  { short: 'TB', one: 'terabyte', many: 'terabytes' },
] as const;

/** The size in its largest unit (1,000-based, as iOS and Android show sizes): one decimal under 10. */
function sizeParts(bytes: number): { value: number; unit: (typeof UNITS)[number] | null } {
  if (bytes < 1_000) return { value: Math.max(0, Math.round(bytes)), unit: null };
  let scaled = bytes / 1_000;
  let index = 0;
  for (;;) {
    const rounded = scaled < 10 ? Math.round(scaled * 10) / 10 : Math.round(scaled);
    if (rounded < 1_000 || index === UNITS.length - 1) return { value: rounded, unit: UNITS[index]! };
    scaled /= 1_000;
    index += 1;
  }
}

const number = (value: number) => value.toLocaleString('en-GB', { maximumFractionDigits: 1 });

/** "88 KB", "2.3 MB", "1 byte". */
export function formatFileSize(bytes: number): string {
  const { value, unit } = sizeParts(bytes);
  if (unit === null) return `${number(value)} ${value === 1 ? 'byte' : 'bytes'}`;
  return `${number(value)} ${unit.short}`;
}

/** "2.3 megabytes": screen readers don't all read "MB" as a unit. */
export function spokenFileSize(bytes: number): string {
  const { value, unit } = sizeParts(bytes);
  if (unit === null) return `${number(value)} ${value === 1 ? 'byte' : 'bytes'}`;
  return `${number(value)} ${value === 1 ? unit.one : unit.many}`;
}
