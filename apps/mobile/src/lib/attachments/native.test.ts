// The device side of attachments, against small stand-ins for the Expo modules: which options the
// pickers get (they decide whether HEIC arrives as JPEG), how HEIC is converted, where files are
// staged, and what the upload task is asked to send.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakes = vi.hoisted(() => {
  /** Paths of files that exist, with their sizes. */
  const disk = new Map<string, number>();
  const operations: string[] = [];
  const uploadTasks: { url: string; fileUri: string; options: Record<string, unknown>; released: boolean }[] = [];
  return { disk, operations, uploadTasks, moveFails: false };
});

vi.mock('expo-file-system', () => {
  const join = (parts: unknown[]) => {
    const [first = '', ...rest] = parts.map((part) => (typeof part === 'string' ? part : (part as { uri: string }).uri));
    return [first.replace(/\/+$/, ''), ...rest.map((part) => part.replace(/^\/+|\/+$/g, ''))].join('/');
  };
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.split('/').filter(Boolean).pop() ?? '';
    }
    get parentDirectory() {
      return new Directory(this.uri.split('/').slice(0, -1).join('/'));
    }
    get exists() {
      return true;
    }
    create(options: unknown) {
      fakes.operations.push(`mkdir ${this.uri} ${JSON.stringify(options)}`);
    }
    delete() {
      fakes.operations.push(`rmdir ${this.uri}`);
    }
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get parentDirectory() {
      return new Directory(this.uri.split('/').slice(0, -1).join('/'));
    }
    get exists() {
      return fakes.disk.has(this.uri);
    }
    get size() {
      return fakes.disk.get(this.uri) ?? 0;
    }
    delete() {
      fakes.disk.delete(this.uri);
      fakes.operations.push(`rm ${this.uri}`);
    }
    moveSync(target: File) {
      if (fakes.moveFails) throw new Error('cross-device move');
      fakes.disk.set(target.uri, fakes.disk.get(this.uri) ?? 0);
      fakes.disk.delete(this.uri);
      fakes.operations.push(`mv ${this.uri} ${target.uri}`);
      this.uri = target.uri;
    }
    copySync(target: File) {
      fakes.disk.set(target.uri, fakes.disk.get(this.uri) ?? 0);
      fakes.operations.push(`cp ${this.uri} ${target.uri}`);
    }
  }
  class UploadTask {
    private readonly record: (typeof fakes.uploadTasks)[number];
    constructor(file: File, url: string, options: Record<string, unknown>) {
      this.record = { url, fileUri: file.uri, options, released: false };
      fakes.uploadTasks.push(this.record);
    }
    async uploadAsync() {
      (this.record.options.onProgress as (data: { bytesSent: number; totalBytes: number }) => void)({ bytesSent: 5, totalBytes: 10 });
      return { status: 201, headers: { 'content-type': 'application/json' }, body: '{"id":"m-1"}' };
    }
    release() {
      this.record.released = true;
    }
  }
  return { Directory, File, UploadTask, UploadType: { BINARY_CONTENT: 0, MULTIPART: 1 }, Paths: { cache: new Directory('file:///cache') } };
});

const picker = vi.hoisted(() => ({
  launchImageLibraryAsync: vi.fn(),
  launchCameraAsync: vi.fn(),
  requestCameraPermissionsAsync: vi.fn(),
}));
vi.mock('expo-image-picker', () => ({ ...picker, UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' } }));

const documents = vi.hoisted(() => ({ getDocumentAsync: vi.fn() }));
vi.mock('expo-document-picker', () => documents);

const manipulator = vi.hoisted(() => ({ loaded: [] as unknown[], resized: [] as unknown[], saved: [] as unknown[] }));
vi.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg', PNG: 'png' },
  ImageManipulator: {
    manipulate: (uri: string, options?: unknown) => {
      manipulator.loaded.push({ uri, options });
      const context = {
        resize: (size: unknown) => {
          manipulator.resized.push(size);
          return context;
        },
        renderAsync: async () => ({
          saveAsync: async (options: unknown) => {
            manipulator.saved.push({ uri, options });
            fakes.disk.set('file:///cache/ImageManipulator/out.jpg', 900);
            return { uri: 'file:///cache/ImageManipulator/out.jpg', width: 4096, height: 3072 };
          },
          release: () => undefined,
        }),
        release: () => undefined,
      };
      return context;
    },
  },
}));

const { nativeAttachmentDeps, pickFiles, pickPhotos, pickProfilePhoto, takePhoto, uploadTransport } = await import('./native');

beforeEach(() => {
  fakes.disk.clear();
  fakes.operations.length = 0;
  fakes.uploadTasks.length = 0;
  fakes.moveFails = false;
  manipulator.loaded.length = 0;
  manipulator.resized.length = 0;
  manipulator.saved.length = 0;
  vi.clearAllMocks();
});

const asset = (overrides: Record<string, unknown>) => ({ uri: 'file:///cache/ImagePicker/1.jpg', width: 4032, height: 3024, fileSize: 2000, ...overrides });

describe('pickPhotos', () => {
  it('asks for several photos in picking order, in their most compatible form and at full quality', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: false, assets: [asset({ fileName: 'IMG_0001.JPG', mimeType: 'image/jpeg' })] });
    await pickPhotos(4);
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        selectionLimit: 4,
        orderedSelection: true,
        quality: 1,
        preferredAssetRepresentationMode: 'compatible',
      }),
    );
  });

  it('marks HEIC for conversion, keeps GIFs as they are, and names photos without one', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [
        asset({ fileName: 'IMG_0002.heic', mimeType: 'image/heic', uri: 'file:///cache/ImagePicker/2.jpeg' }),
        asset({ fileName: 'party.gif', mimeType: 'image/gif' }),
        asset({ fileName: null, mimeType: 'image/jpeg', width: 0, height: 0 }),
      ],
    });
    const photos = await pickPhotos(10);
    expect(photos?.map(({ file, convert }) => [file.name, convert, file.kind])).toEqual([
      ['IMG_0002.heic', true, 'image'],
      ['party.gif', false, 'image'],
      ['photo-3.jpg', false, 'image'],
    ]);
    expect(photos?.[2]?.file).toMatchObject({ width: null, height: null });
  });

  it('gives nothing when the person cancels', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickPhotos(10)).toBeNull();
  });
});

describe('pickProfilePhoto', () => {
  it('asks for one photo, cropped square in the system’s editor, in its most compatible form', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: false, assets: [asset({ fileName: 'IMG_0001.JPG', mimeType: 'image/jpeg', width: 1200, height: 1200 })] });
    const photo = await pickProfilePhoto();
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], exif: false, preferredAssetRepresentationMode: 'compatible' }),
    );
    expect(picker.launchImageLibraryAsync.mock.calls[0]![0]).not.toHaveProperty('allowsMultipleSelection', true);
    expect(photo).toMatchObject({ convert: false, file: { name: 'IMG_0001.JPG', mimeType: 'image/jpeg', kind: 'image', size: 2000, width: 1200, height: 1200 } });
  });

  it('marks a HEIC for conversion, and names a photo without one', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: false, assets: [asset({ fileName: null, mimeType: 'image/heic' })] });
    expect(await pickProfilePhoto()).toMatchObject({ convert: true, file: { name: 'photo.jpg' } });
  });

  it('gives nothing when the person cancels', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickProfilePhoto()).toBeNull();
  });
});

describe('takePhoto', () => {
  it('asks for the camera first, and says when it was refused', async () => {
    picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false });
    expect(await takePhoto()).toEqual({ kind: 'denied', canAskAgain: false });
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
  });

  it('returns the photo taken, or that there is no camera', async () => {
    picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true });
    picker.launchCameraAsync.mockResolvedValue({ canceled: false, assets: [asset({ fileName: null, mimeType: 'image/jpeg' })] });
    expect(await takePhoto()).toMatchObject({ kind: 'photo', photo: { convert: false, file: { name: 'photo.jpg' } } });

    picker.launchCameraAsync.mockRejectedValue(new Error('Camera not available on simulator'));
    expect(await takePhoto()).toEqual({ kind: 'unavailable' });
  });
});

describe('pickFiles', () => {
  it('keeps each file’s own name and type, and never converts', async () => {
    documents.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///cache/DocumentPicker/ABC.pdf', name: 'Quarterly "final".pdf', mimeType: 'application/pdf', size: 88_000 },
        { uri: 'file:///cache/DocumentPicker/DEF.heic', name: 'IMG_0003.HEIC', mimeType: 'image/heic', size: 1_000 },
        { uri: 'file:///cache/DocumentPicker/GHI.png', name: 'chart.png', mimeType: 'image/png', size: 500 },
      ],
    });
    const files = await pickFiles();
    expect(documents.getDocumentAsync).toHaveBeenCalledWith({ type: '*/*', multiple: true, copyToCacheDirectory: true });
    expect(files?.map(({ file, convert }) => [file.name, file.kind, convert])).toEqual([
      ["Quarterly 'final'.pdf", 'file', false],
      ['IMG_0003.HEIC', 'file', false],
      ['chart.png', 'image', false],
    ]);
  });
});

describe('preparing a file for upload', () => {
  const heic = {
    uri: 'file:///cache/ImagePicker/2.jpeg',
    name: 'IMG_0002.heic',
    mimeType: 'image/heic',
    kind: 'image' as const,
    size: 3000,
    width: 8064,
    height: 6048,
  };

  it('turns HEIC into a JPEG no larger than the server’s biggest variant, named .jpg, in its own folder', async () => {
    fakes.disk.set(heic.uri, 3000);
    const ready = await nativeAttachmentDeps.prepare({ file: heic, convert: true }, 'new:abc:1');
    // Decoded at that size, so a 50-megapixel photo never sits in memory whole.
    expect(manipulator.loaded).toEqual([{ uri: heic.uri, options: { maxWidth: 4096, maxHeight: 4096 } }]);
    expect(manipulator.resized).toEqual([]);
    expect(manipulator.saved).toEqual([{ uri: heic.uri, options: { format: 'jpeg', compress: 0.9 } }]);
    expect(ready).toMatchObject({ uri: 'file:///cache/beacon-uploads/new-abc-1/IMG_0002.jpg', name: 'IMG_0002.jpg', mimeType: 'image/jpeg', width: 4096, height: 3072 });
    expect(fakes.disk.has(heic.uri)).toBe(false);
  });

  it('moves other files under their own name, and copies when a move isn’t possible', async () => {
    const pdf = { uri: 'file:///cache/DocumentPicker/ABC.pdf', name: 'Report.pdf', mimeType: 'application/pdf', kind: 'file' as const, size: 10, width: null, height: null };
    fakes.disk.set(pdf.uri, 10);
    expect((await nativeAttachmentDeps.prepare({ file: pdf, convert: false }, 'k1')).uri).toBe('file:///cache/beacon-uploads/k1/Report.pdf');
    expect(manipulator.saved).toEqual([]);

    fakes.moveFails = true;
    fakes.disk.set(pdf.uri, 10);
    expect((await nativeAttachmentDeps.prepare({ file: pdf, convert: false }, 'k2')).uri).toBe('file:///cache/beacon-uploads/k2/Report.pdf');
    expect(fakes.operations).toContain('cp file:///cache/DocumentPicker/ABC.pdf file:///cache/beacon-uploads/k2/Report.pdf');
    // The picker's copy goes once there's this one.
    expect(fakes.disk.has(pdf.uri)).toBe(false);
  });

  it('deletes a staged copy and its folder when it’s no longer needed', () => {
    fakes.disk.set('file:///cache/beacon-uploads/k1/Report.pdf', 10);
    nativeAttachmentDeps.discard({ uri: 'file:///cache/beacon-uploads/k1/Report.pdf', name: 'Report.pdf', mimeType: 'application/pdf', kind: 'file', size: 10, width: null, height: null });
    expect(fakes.operations).toEqual(['rm file:///cache/beacon-uploads/k1/Report.pdf', 'rmdir file:///cache/beacon-uploads/k1']);
  });
});

describe('uploadTransport', () => {
  it('sends one multipart part named file, with the headers, progress and cancellation it was given', async () => {
    const onProgress = vi.fn();
    const signal = new AbortController().signal;
    const answer = await uploadTransport({
      url: 'https://beacon.example.com/api/v1/uploads',
      fileUri: 'file:///cache/beacon-uploads/k1/Report.pdf',
      mimeType: 'application/pdf',
      headers: { Authorization: 'Bearer t', Accept: 'application/json' },
      onProgress,
      signal,
    });
    expect(answer).toEqual({ status: 201, headers: { 'content-type': 'application/json' }, body: '{"id":"m-1"}' });
    const [task] = fakes.uploadTasks;
    expect(task).toMatchObject({
      url: 'https://beacon.example.com/api/v1/uploads',
      fileUri: 'file:///cache/beacon-uploads/k1/Report.pdf',
      options: { httpMethod: 'POST', uploadType: 1, fieldName: 'file', mimeType: 'application/pdf', headers: { Authorization: 'Bearer t', Accept: 'application/json' }, signal },
      released: true,
    });
    expect(onProgress).toHaveBeenCalledWith(5, 10);
  });
});
