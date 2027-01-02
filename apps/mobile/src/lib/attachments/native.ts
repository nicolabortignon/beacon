// The device side of attachments, and of the profile photo, which is uploaded the same way: the
// photo library, the camera and the document picker; turning HEIC (and any other format the server
// wouldn't keep as an image) into JPEG; copying each file under its own name, which the upload uses
// as the part's file name; and the upload itself, through expo-file-system with progress. Thin on
// purpose: the rules live in the pure modules beside it (and lib/profilePhoto.ts).

import * as DocumentPicker from 'expo-document-picker';
import { File, UploadTask, UploadType } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { STAGING_DIRECTORY, deleteQuietly, stagingFolder } from '../media/caches';
import type { UploadTransport } from '../mediaApi';
import type { PhotoDevice } from '../profilePhoto';
import { needsJpegConversion, uploadFileName, withExtension } from './files';
import type { LocalFile } from './state';
import type { AttachmentDeps, PickedFile } from './useComposerAttachments';

/** The server's `full` variant is at most this long on its long side, so a conversion needs no more. */
const MAX_CONVERTED_SIDE = 4096;
const JPEG_QUALITY = 0.9;
const IMAGE_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

function photoFrom(asset: ImagePicker.ImagePickerAsset, fallbackName: string): PickedFile {
  const convert = needsJpegConversion(asset.mimeType, asset.fileName ?? asset.uri);
  return {
    file: {
      uri: asset.uri,
      name: uploadFileName(asset.fileName, fallbackName),
      mimeType: asset.mimeType ?? 'image/jpeg',
      kind: 'image',
      size: asset.fileSize ?? null,
      width: asset.width > 0 ? asset.width : null,
      height: asset.height > 0 ? asset.height : null,
    },
    convert,
  };
}

/**
 * Photos from the library, in the order they were picked, at most `limit`. iOS hands over its most
 * compatible version of each (JPEG for HEIC); anything still not JPEG, PNG, GIF or WebP, such as
 * Android's HEIC, is converted when it's prepared. Null when the person cancels.
 */
export async function pickPhotos(limit: number): Promise<PickedFile[] | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    selectionLimit: limit,
    orderedSelection: true,
    // Below 1, Android re-encodes GIFs as JPEG and they stop moving.
    quality: 1,
    exif: false,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  if (result.canceled) return null;
  return result.assets.slice(0, limit).map((asset, index) => photoFrom(asset, `photo-${index + 1}.jpg`));
}

/**
 * A profile photo from the library, cropped square in the system's own editor (iOS's is always
 * square; Android's takes the aspect). It's re-encoded there, so quality below 1 only makes it
 * smaller: the server remakes it at 512 px. Null when the person cancels.
 */
export async function pickProfilePhoto(): Promise<PickedFile | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: JPEG_QUALITY,
    exif: false,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  const asset = result.canceled ? undefined : result.assets[0];
  return asset === undefined ? null : photoFrom(asset, 'photo.jpg');
}

export type CameraResult =
  | { readonly kind: 'photo'; readonly photo: PickedFile }
  | { readonly kind: 'cancelled' }
  /** The person said no, now or before; `canAskAgain` is false once only Settings can change it. */
  | { readonly kind: 'denied'; readonly canAskAgain: boolean }
  /** No camera, such as in the iOS Simulator. */
  | { readonly kind: 'unavailable' };

/** A photo from the camera, as a JPEG. */
export async function takePhoto(): Promise<CameraResult> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { kind: 'denied', canAskAgain: permission.canAskAgain };
    const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: JPEG_QUALITY, exif: false });
    const asset = result.canceled ? undefined : result.assets[0];
    return asset === undefined ? { kind: 'cancelled' } : { kind: 'photo', photo: photoFrom(asset, 'photo.jpg') };
  } catch {
    return { kind: 'unavailable' };
  }
}

/** Files from the document picker, as they are: a HEIC picked as a file stays one. Null when cancelled. */
export async function pickFiles(): Promise<PickedFile[] | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return null;
  return result.assets.map((asset) => {
    const mimeType = asset.mimeType ?? 'application/octet-stream';
    return {
      file: {
        uri: asset.uri,
        name: uploadFileName(asset.name, 'file'),
        mimeType,
        kind: IMAGE_TYPES.has(mimeType.toLowerCase()) ? 'image' : 'file',
        size: asset.size ?? null,
        width: null,
        height: null,
      },
      convert: false,
    };
  });
}

/**
 * Re-encodes a photo as JPEG, no larger than the server's biggest variant, and drops the original
 * copy. The photo is decoded at that size, so a 50-megapixel one never sits in memory whole.
 */
async function convertToJpeg(file: LocalFile): Promise<LocalFile> {
  const context = ImageManipulator.manipulate(file.uri, { maxWidth: MAX_CONVERTED_SIDE, maxHeight: MAX_CONVERTED_SIDE });
  try {
    const image = await context.renderAsync();
    try {
      const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: JPEG_QUALITY });
      discardUri(file.uri);
      return { ...file, uri: saved.uri, name: withExtension(file.name, 'jpg'), mimeType: 'image/jpeg', width: saved.width, height: saved.height, size: null };
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}

/**
 * Moves (or, failing that, copies) the file into its own folder under its upload name: the upload
 * names the multipart part after the file, and the pickers' copies have generated names. Copies
 * left behind are deleted at launch and at sign-out (media/caches.ts).
 */
function stage(file: LocalFile, key: string): LocalFile {
  const directory = stagingFolder(key);
  directory.create({ intermediates: true, idempotent: true });
  const target = new File(directory, file.name);
  const source = new File(file.uri);
  try {
    source.moveSync(target, { overwrite: true });
  } catch {
    new File(file.uri).copySync(target, { overwrite: true });
    // The picker's copy isn't needed once there's this one.
    deleteQuietly(new File(file.uri));
  }
  return { ...file, uri: target.uri, size: target.size > 0 ? target.size : file.size };
}

/** Deletes a file, and its staging folder when it has one. Best effort. */
function discardUri(uri: string): void {
  try {
    const file = new File(uri);
    const folder = file.parentDirectory;
    if (file.exists) file.delete();
    if (folder.parentDirectory.name === STAGING_DIRECTORY && folder.exists) folder.delete();
  } catch {
    // Nothing more to do: the cache is the system's to clear.
  }
}

/** One multipart part named `file`, sent by the platform with progress and the client's headers. */
export const uploadTransport: UploadTransport = async (request) => {
  const task = new UploadTask(new File(request.fileUri), request.url, {
    httpMethod: 'POST',
    uploadType: UploadType.MULTIPART,
    fieldName: 'file',
    mimeType: request.mimeType,
    headers: { ...request.headers },
    onProgress: ({ bytesSent, totalBytes }) => request.onProgress(bytesSent, totalBytes),
    signal: request.signal,
  });
  try {
    const { status, headers, body } = await task.uploadAsync();
    return { status, headers, body };
  } finally {
    task.release();
  }
};

/** What the composer's attachments hook runs on in the app. */
export const nativeAttachmentDeps: AttachmentDeps = {
  prepare: async ({ file, convert }, key) => stage(convert ? await convertToJpeg(file) : file, key),
  transport: uploadTransport,
  discard: (file) => discardUri(file.uri),
};

/** What a new profile photo runs on in the app: its own picker, and the attachments' copy and upload. */
export const nativePhotoDevice: PhotoDevice = {
  pick: pickProfilePhoto,
  prepare: nativeAttachmentDeps.prepare,
  transport: uploadTransport,
  discard: nativeAttachmentDeps.discard,
};
