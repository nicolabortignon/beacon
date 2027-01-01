// The media Beacon keeps on the device, against a small stand-in for the cache folder: what's
// deleted at sign-out, what's swept at launch, and the folder names files go under.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({
  /** File URIs, with when each was last modified. */
  files: new Map<string, number>(),
  directories: new Set<string>(),
  /** Folders whose contents can't be listed. */
  unreadable: new Set<string>(),
}));

vi.mock('expo-file-system', () => {
  const join = (parts: unknown[]) => {
    const [first = '', ...rest] = parts.map((part) => (typeof part === 'string' ? part : (part as { uri: string }).uri));
    return [first.replace(/\/+$/, ''), ...rest.map((part) => part.replace(/^\/+|\/+$/g, ''))].join('/');
  };
  const directlyIn = (parent: string, uri: string) => uri.startsWith(`${parent}/`) && !uri.slice(parent.length + 1).includes('/');
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.split('/').pop() ?? '';
    }
    get exists() {
      return disk.directories.has(this.uri);
    }
    list() {
      if (!this.exists || disk.unreadable.has(this.uri)) throw new Error(`Can’t read ${this.uri}`);
      return [
        ...[...disk.directories].filter((uri) => directlyIn(this.uri, uri)).map((uri) => new Directory(uri)),
        ...[...disk.files.keys()].filter((uri) => directlyIn(this.uri, uri)).map((uri) => new File(uri)),
      ];
    }
    delete() {
      if (!this.exists) throw new Error(`No folder at ${this.uri}`);
      for (const uri of [...disk.directories]) if (uri === this.uri || uri.startsWith(`${this.uri}/`)) disk.directories.delete(uri);
      for (const uri of [...disk.files.keys()]) if (uri.startsWith(`${this.uri}/`)) disk.files.delete(uri);
    }
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return disk.files.has(this.uri);
    }
    get lastModified() {
      return disk.files.get(this.uri) ?? null;
    }
    delete() {
      disk.files.delete(this.uri);
    }
  }
  return { Directory, File, Paths: { cache: new Directory('file:///cache') } };
});

const { DOWNLOAD_MAX_AGE_MS, deleteMediaFiles, downloadFolder, stagingFolder, sweepDownloads, sweepMediaFiles } = await import('./caches');

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

/** A file in the cache, with the folders above it. */
function put(path: string, lastModified = NOW) {
  const uri = `file:///cache/${path}`;
  disk.files.set(uri, lastModified);
  const parts = uri.split('/');
  for (let end = 4; end < parts.length; end++) disk.directories.add(parts.slice(0, end).join('/'));
}

/** Everything under the cache folder, as paths relative to it. */
const contents = () => [...disk.files.keys()].map((uri) => uri.replace('file:///cache/', '')).sort();

beforeEach(() => {
  disk.files.clear();
  disk.directories.clear();
  disk.unreadable.clear();
  disk.directories.add('file:///cache');
});

describe('deleteMediaFiles', () => {
  it('deletes every download, every upload copy and the pickers’ copies, and nothing else in the cache', () => {
    put('beacon-downloads/m-1/Payslip March.pdf');
    put('beacon-downloads/m-2/Offsite.jpg');
    put('beacon-uploads/new-abc-1/IMG_0001.jpg');
    put('ImagePicker/5F1C.jpeg');
    put('DocumentPicker/9A2E.pdf');
    put('http-cache/entry');

    deleteMediaFiles();
    expect(contents()).toEqual(['http-cache/entry']);
    expect(disk.directories.has('file:///cache/beacon-downloads')).toBe(false);
    expect(disk.directories.has('file:///cache/beacon-uploads')).toBe(false);
    expect(disk.directories.has('file:///cache/ImagePicker')).toBe(false);
    expect(disk.directories.has('file:///cache/DocumentPicker')).toBe(false);
  });

  it('is fine when there is nothing to delete', () => {
    expect(() => deleteMediaFiles()).not.toThrow();
  });
});

describe('sweepDownloads', () => {
  it('deletes downloads older than an hour, but not newer ones or the one being shared', () => {
    put('beacon-downloads/m-old/Old.pdf', NOW - DOWNLOAD_MAX_AGE_MS - MINUTE);
    put('beacon-downloads/m-recent/Recent.pdf', NOW - 10 * MINUTE);
    put('beacon-downloads/m-sharing/Sharing.pdf', NOW - 3 * DOWNLOAD_MAX_AGE_MS);
    disk.directories.add('file:///cache/beacon-downloads/m-empty');

    sweepDownloads(NOW, ['m-sharing']);
    expect(contents()).toEqual(['beacon-downloads/m-recent/Recent.pdf', 'beacon-downloads/m-sharing/Sharing.pdf']);
    expect(disk.directories.has('file:///cache/beacon-downloads/m-empty')).toBe(false);
  });

  it('goes on past a folder it can’t read', () => {
    put('beacon-downloads/m-a/A.pdf', NOW - 2 * DOWNLOAD_MAX_AGE_MS);
    put('beacon-downloads/m-b/B.pdf', NOW - 2 * DOWNLOAD_MAX_AGE_MS);
    disk.unreadable.add('file:///cache/beacon-downloads/m-a');

    sweepDownloads(NOW);
    expect(contents()).toEqual(['beacon-downloads/m-a/A.pdf']);
  });

  it('is fine when nothing has been downloaded', () => {
    expect(() => sweepDownloads(NOW)).not.toThrow();
  });
});

describe('sweepMediaFiles', () => {
  it('at launch, deletes upload and picker copies left behind, and downloads that have aged out', () => {
    put('beacon-uploads/new-abc-1/IMG_0001.jpg', NOW - MINUTE);
    put('ImagePicker/5F1C.jpeg', NOW - MINUTE);
    put('DocumentPicker/9A2E.pdf', NOW - MINUTE);
    put('beacon-downloads/m-old/Old.pdf', NOW - 2 * DOWNLOAD_MAX_AGE_MS);
    put('beacon-downloads/m-recent/Recent.pdf', NOW - MINUTE);

    sweepMediaFiles(NOW);
    expect(contents()).toEqual(['beacon-downloads/m-recent/Recent.pdf']);
  });
});

describe('folders', () => {
  it('gives each download and each upload copy its own folder, with a name that can’t leave it', () => {
    expect(downloadFolder('3f2b9c1e-aaaa-4bbb-8ccc-000000000001').uri).toBe('file:///cache/beacon-downloads/3f2b9c1e-aaaa-4bbb-8ccc-000000000001');
    expect(downloadFolder('../../Documents').uri).toBe('file:///cache/beacon-downloads/------Documents');
    expect(stagingFolder('new:abc:1').uri).toBe('file:///cache/beacon-uploads/new-abc-1');
  });
});
