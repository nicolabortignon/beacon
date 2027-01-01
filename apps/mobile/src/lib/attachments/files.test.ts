import { describe, expect, it } from 'vitest';
import { fileTypeFor, formatFileSize, needsJpegConversion, spokenFileSize, uploadFileName, withExtension } from './files';

describe('uploadFileName', () => {
  it('keeps ordinary names, including accents and emoji', () => {
    expect(uploadFileName('Quarterly report.pdf', 'file')).toBe('Quarterly report.pdf');
    expect(uploadFileName('Café menu 🍰.png', 'file')).toBe('Café menu 🍰.png');
  });

  it('removes what would break the multipart header or hide what the file is', () => {
    expect(uploadFileName('a\nb\r"c".txt', 'file')).toBe("ab'c'.txt");
    expect(uploadFileName('invoice\u202Efdp.exe', 'file')).toBe('invoicefdp.exe');
    expect(uploadFileName('../../etc/passwd', 'file')).toBe('.._.._etc_passwd');
    expect(uploadFileName('back\\slash.doc', 'file')).toBe('back_slash.doc');
  });

  it('shortens long names to 200 characters, keeping the extension', () => {
    const name = uploadFileName(`${'é'.repeat(300)}.pdf`, 'file');
    expect(Array.from(name)).toHaveLength(200);
    expect(name.endsWith('.pdf')).toBe(true);
  });

  it('falls back when nothing usable is left', () => {
    expect(uploadFileName('  ', 'photo.jpg')).toBe('photo.jpg');
    expect(uploadFileName(null, 'photo.jpg')).toBe('photo.jpg');
    expect(uploadFileName('\u2066\u2069', 'file')).toBe('file');
  });

  it('never gives a name made only of dots, which would point at a folder instead of a file', () => {
    expect(uploadFileName('.', 'file')).toBe('file');
    expect(uploadFileName('..', 'file')).toBe('file');
    expect(uploadFileName(' ... ', 'photo.jpg')).toBe('photo.jpg');
    expect(uploadFileName(`${'.'.repeat(250)}${'a'.repeat(150)}`, 'file')).toBe('file');
    expect(uploadFileName('.env', 'file')).toBe('.env');
  });
});

describe('withExtension', () => {
  it('replaces the extension, or adds one', () => {
    expect(withExtension('IMG_0001.HEIC', 'jpg')).toBe('IMG_0001.jpg');
    expect(withExtension('IMG_0001', 'jpg')).toBe('IMG_0001.jpg');
    expect(withExtension('.heic', 'jpg')).toBe('.heic.jpg');
  });
});

describe('needsJpegConversion', () => {
  it('converts HEIC and other formats the server would keep as a file', () => {
    expect(needsJpegConversion('image/heic', 'IMG_0001.HEIC')).toBe(true);
    expect(needsJpegConversion('image/heif', null)).toBe(true);
    expect(needsJpegConversion('image/heic-sequence', null)).toBe(true);
    expect(needsJpegConversion('image/avif', 'a.avif')).toBe(true);
    expect(needsJpegConversion(undefined, 'IMG_0002.heic')).toBe(true);
    expect(needsJpegConversion(undefined, null)).toBe(true);
  });

  it('leaves JPEG, PNG, GIF and WebP alone, so animated GIFs stay animated', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'IMAGE/JPEG']) expect(needsJpegConversion(type, null), type).toBe(false);
    expect(needsJpegConversion(undefined, 'photo.JPG')).toBe(false);
    expect(needsJpegConversion('', 'animation.gif')).toBe(false);
  });

  it('believes the bytes’ type over the name (Android names HEIC copies .jpeg)', () => {
    expect(needsJpegConversion('image/heic', 'IMG_0003.jpeg')).toBe(true);
  });
});

describe('fileTypeFor', () => {
  it('names the type from the server’s content type, then the file name', () => {
    expect(fileTypeFor('application/pdf', 'x')).toEqual({ icon: 'pdf', label: 'PDF' });
    expect(fileTypeFor('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.docx')).toEqual({ icon: 'document', label: 'Document' });
    expect(fileTypeFor('application/octet-stream', 'budget.xlsx')).toEqual({ icon: 'spreadsheet', label: 'Spreadsheet' });
    expect(fileTypeFor('text/csv', 'export.csv')).toEqual({ icon: 'spreadsheet', label: 'Spreadsheet' });
    expect(fileTypeFor('application/vnd.ms-powerpoint', 'deck.ppt')).toEqual({ icon: 'presentation', label: 'Presentation' });
    expect(fileTypeFor('application/zip', 'x.zip')).toEqual({ icon: 'archive', label: 'Archive' });
    expect(fileTypeFor('video/mp4', 'clip.mp4')).toEqual({ icon: 'video', label: 'Video' });
    expect(fileTypeFor('audio/mpeg', 'memo.mp3')).toEqual({ icon: 'audio', label: 'Audio' });
    expect(fileTypeFor('image/svg+xml', 'logo.svg')).toEqual({ icon: 'image', label: 'Image' });
    expect(fileTypeFor('text/plain', 'notes.txt')).toEqual({ icon: 'text', label: 'Text' });
    expect(fileTypeFor('application/octet-stream', 'mystery')).toEqual({ icon: 'file', label: 'File' });
  });
});

describe('formatFileSize', () => {
  it('counts in bytes, KB, MB and GB (1,000-based), with one decimal under 10', () => {
    expect(formatFileSize(0)).toBe('0 bytes');
    expect(formatFileSize(1)).toBe('1 byte');
    expect(formatFileSize(999)).toBe('999 bytes');
    expect(formatFileSize(1_000)).toBe('1 KB');
    expect(formatFileSize(1_540)).toBe('1.5 KB');
    expect(formatFileSize(88_000)).toBe('88 KB');
    expect(formatFileSize(999_999)).toBe('1 MB');
    expect(formatFileSize(2_345_678)).toBe('2.3 MB');
    expect(formatFileSize(104_857_600)).toBe('105 MB');
    expect(formatFileSize(1_500_000_000)).toBe('1.5 GB');
  });

  it('spells the unit out for screen readers', () => {
    expect(spokenFileSize(1)).toBe('1 byte');
    expect(spokenFileSize(2_345_678)).toBe('2.3 megabytes');
    expect(spokenFileSize(1_000)).toBe('1 kilobyte');
    expect(spokenFileSize(1_500_000_000)).toBe('1.5 gigabytes');
  });
});
